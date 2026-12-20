// =============================================================================
// The agentic proposer: a read-only FreeCode agent over the workdir, instead
// of v1's one model call over a digest.
// Spec: docs/specs/2026-12-19-agentic-proposer.md §4
//
// `explore` mode (read, grep, glob, ls; nothing that writes or runs), rooted
// at the workdir. A `question` is declined, as the eval runner does: headless,
// nothing answers it. The reply is the LAST assistant message, parsed by v1's
// parser — models narrate between tool calls, and only the end is the answer.
// Memory is off for the run: a proposer session must neither recall the
// user's memories into its evidence nor extract new ones from it.
// =============================================================================

import { buildTrace } from "../../rollout/trace.js";
import { loadSessionEvents } from "../../rollout/history.js";
import type { SerializedMessage } from "../../session/store.js";
import { caseLabel } from "./manifest.js";
import { parseCandidates, type ProposeResult } from "./propose.js";

export const AGENT_PROPOSER_LIMITS = {
  /** Model turns before the loop stops itself. */
  maxTurns: 40,
  /** The whole run, as a backstop for anything that hangs without a timeout of its own. */
  timeoutMs: 30 * 60_000,
};

const MEMORY_OFF = ["FREECODE_DISABLE_MEMORY_EXTRACTION", "FREECODE_DISABLE_MEMORY_RECALL", "FREECODE_DISABLE_MEMORY_CONSOLIDATION"];

/**
 * v1's parser, with evidence labels brought to `case:<id>`: the workdir files
 * a case under `cases/<suite>/<id>/`, and a suite-qualified label failed
 * every static check (all 4 of the first live comparison's candidates).
 */
export function parseAgentReply(raw: string, max: number): ReturnType<typeof parseCandidates> {
  const parsed = parseCandidates(raw, max);
  return { ...parsed, candidates: parsed.candidates.map((c) => ({ ...c, evidence: c.evidence.map(caseLabel) })) };
}

export function agentPrompt(maxCandidates: number): string {
  return [
    "You are proposing changes to FreeCode's system prompt, from the evidence in this directory.",
    "Start with README.md: it lists the cases worth reading and the rules every change is held to.",
    "Read the transcripts of failing and slow cases before proposing: a rule must explain what you saw the agent do, in more than one case.",
    `Propose at most ${maxCandidates} changes. Your final message is the JSON reply described in README.md, and nothing else.`,
  ].join("\n\n");
}

/** Text of the last assistant message that has any. */
export function finalReply(messages: readonly SerializedMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    const text = m.parts.filter((p) => p.type === "text").map((p) => p.content ?? "").join("\n").trim();
    if (text) return text;
  }
  return "";
}

export interface AgentProposeInput {
  /** Absolute; the workdir, already written. */
  workdir: string;
  provider: string;
  model: string;
  maxCandidates: number;
}

export async function agentPropose(input: AgentProposeInput): Promise<ProposeResult & { sessionId: string }> {
  const { getAppRuntime } = await import("../../effect/runtime.js");
  const { createAgentLoopEffect } = await import("../../agent/loop.js");
  const { getSessionManager } = await import("../../session/index.js");
  const { bus, rejectQuestion } = await import("../../bus/index.js");
  const { getAgentRegistry } = await import("../../agent/registry/index.js");
  const { disposeShellRegistry } = await import("../../tools/shells/index.js");
  const { disposeCacheWarmer } = await import("../../providers/cache-warmer.js");
  const { createSessionStore } = await import("../../session/store.js");
  const os = await import("os");
  const path = await import("path");

  const saved = MEMORY_OFF.map((k) => [k, process.env[k]] as const);
  for (const k of MEMORY_OFF) process.env[k] = "1";
  const sessionId = await (await getSessionManager()).start(input.workdir, input.provider);
  const unsubscribe = bus.subscribe("question.asked", (e) => {
    if (e.sessionId === sessionId) rejectQuestion(e.requestId);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const loop = await getAppRuntime().runPromise(
      createAgentLoopEffect(sessionId, { maxIterations: AGENT_PROPOSER_LIMITS.maxTurns }),
    );
    const run = getAppRuntime().runPromise(
      loop.runEffect({
        prompt: agentPrompt(input.maxCandidates),
        sessionId,
        provider: input.provider,
        model: input.model,
        projectPath: input.workdir,
        agentMode: "explore",
      }),
    );
    await Promise.race([
      run,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          loop.interrupt();
          reject(new Error(`agent proposer exceeded ${AGENT_PROPOSER_LIMITS.timeoutMs}ms`));
        }, AGENT_PROPOSER_LIMITS.timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    unsubscribe();
    getAgentRegistry().disposeRoot(sessionId);
    disposeShellRegistry(sessionId);
    disposeCacheWarmer(sessionId);
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  const store = await createSessionStore(path.join(os.homedir(), ".freecode"));
  const raw = finalReply(await store.getMessages(sessionId));
  const recorded = loadSessionEvents(sessionId);
  const spans = recorded ? buildTrace(sessionId, recorded.events).modelSpans : [];
  const read = (recorded?.events ?? []).flatMap((e) => {
    if (e.type !== "function.call" || e.tool !== "read") return [];
    const file = e.args?.filePath ?? e.args?.file_path;
    return typeof file === "string" ? [path.relative(input.workdir, path.resolve(input.workdir, file))] : [];
  });
  const sum = (k: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") =>
    spans.reduce((n, s) => n + (s[k] ?? 0), 0);
  return {
    ...parseAgentReply(raw, input.maxCandidates),
    raw,
    read,
    sessionId,
    model: input.model,
    usage: {
      inputTokens: sum("inputTokens"),
      outputTokens: sum("outputTokens"),
      cacheReadInputTokens: sum("cacheReadTokens"),
      cacheWriteInputTokens: sum("cacheWriteTokens"),
    },
  };
}
