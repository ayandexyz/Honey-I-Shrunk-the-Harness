// =============================================================================
// The real side effects behind `runImprove` (the tests stub every one).
// Spec: docs/specs/2026-12-06-self-improving-harness.md §3, §7
// =============================================================================

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { subscriptionAuth } from "../../providers/config.js";
import { initProviders } from "../../providers/index.js";
import { priceUsd } from "../../providers/pricing.js";
import { loadSessionEvents } from "../../rollout/history.js";
import { runAb } from "../ab-run.js";
import { saveAbReport } from "../ab-artifacts.js";
import { evalRoot, evalsDir, loadSuite } from "../dataset.js";
import { loadExperiments, recordExperiment, type ExperimentRecord } from "../experiments.js";
import { createSessionStore, type SerializedMessage } from "../../session/store.js";
import { loadQuarantine } from "../quarantine.js";
import { runBaseline } from "./baseline.js";
import { agentPropose } from "./agent-propose.js";
import { propose, providerComplete } from "./propose.js";
import { loadRegressionSet } from "./regression.js";
import type { ImproveDeps } from "./run.js";
import { evalSessionIds, recentRealSessions } from "./sessions.js";

/** Real sessions folded per run; the newest win. */
const MAX_SESSIONS = 200;

const splitModel = (spec: string) => {
  const slash = spec.indexOf("/");
  if (slash <= 0) throw new Error(`expected provider/model, got "${spec}"`);
  return { provider: spec.slice(0, slash), model: spec.slice(slash + 1) };
};

export function systemMdPath(): string {
  return path.join(evalRoot(), "apps", "core", "src", "session", "prompt", "system.md");
}

/** The prompt files one side of an experiment ran with, read back while they still exist. */
function sideTexts(side: Record<string, unknown> | undefined): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(side ?? {})) {
    if (!/SYSTEM_FILE$/.test(k) || typeof v !== "string") continue;
    const file = path.resolve(evalRoot(), v);
    if (fs.existsSync(file)) out.push(fs.readFileSync(file, "utf-8"));
  }
  return out;
}

/** Every variant file the ledger has already run, read back for the duplicate check. */
function priorVariants(): string[] {
  return loadExperiments().flatMap((r) => Object.values(r.sides ?? {}).flatMap(sideTexts));
}

/** Every case's opening prompt, across every suite in `evals/`. */
function allCasePrompts(): Set<string> {
  const prompts = new Set<string>();
  for (const f of fs.readdirSync(evalsDir())) {
    // `experiments.jsonl` is the ledger, not a suite.
    if (!f.endsWith(".jsonl") || f === "experiments.jsonl") continue;
    for (const c of loadSuite(f.slice(0, -".jsonl".length))) prompts.add(c.prompt.trim());
  }
  return prompts;
}

export function defaultDeps(proposer: string): ImproveDeps {
  const p = splitModel(proposer);
  return {
    loadCases: loadSuite,
    quarantine: loadQuarantine,
    mustNotRegress: loadRegressionSet,
    runBaseline,
    realSessions: (sinceDays) =>
      recentRealSessions({
        sinceMs: Date.now() - sinceDays * 86_400_000,
        exclude: evalSessionIds(),
        limit: MAX_SESSIONS,
        casePrompts: allCasePrompts(),
      })
        .map((id) => ({ id, events: loadSessionEvents(id)?.events ?? [] }))
        .filter((s) => s.events.length > 0),
    loadEvents: (id) => loadSessionEvents(id)?.events ?? null,
    systemMd: () => fs.readFileSync(systemMdPath(), "utf-8"),
    ledger: loadExperiments,
    priorVariants,
    propose: async (input) => {
      await initProviders();
      return propose({ ...input, complete: providerComplete(p.provider, p.model) });
    },
    proposeAgent: async (input) => {
      await initProviders();
      return agentPropose({ ...input, provider: p.provider, model: p.model });
    },
    transcripts: async (ids) => {
      const store = await createSessionStore(path.join(os.homedir(), ".freecode"));
      const out = new Map<string, SerializedMessage[]>();
      for (const id of ids) {
        const messages = await store.getMessages(id).catch(() => []);
        if (messages.length) out.set(id, messages);
      }
      return out;
    },
    variantText: (r: ExperimentRecord) => sideTexts(r.sides?.candidate)[0],
    // A call through a subscription login has no price (`priceUsd` returns
    // undefined for "oauth"); without the auth mode it was priced at API rates.
    proposerCost: (r) =>
      r.usage
        ? priceUsd(
            p.provider,
            p.model,
            {
              inputTokens: r.usage.inputTokens,
              outputTokens: r.usage.outputTokens,
              cacheReadTokens: r.usage.cacheReadInputTokens,
              cacheWriteTokens: r.usage.cacheWriteInputTokens,
            },
            subscriptionAuth(p.provider),
          )
        : undefined,
    runAb: (options) => runAb(options),
    saveAbReport: (report) => saveAbReport(report),
    record: (hypothesis, report, reportPath, extra) => {
      recordExperiment(hypothesis, report, reportPath, extra);
    },
    writeFile: (file, content) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, "utf-8");
    },
    log: (line) => console.error(line),
  };
}

export function runDirFor(runId: string): string {
  return path.join(os.homedir(), ".freecode", "improve", runId);
}
