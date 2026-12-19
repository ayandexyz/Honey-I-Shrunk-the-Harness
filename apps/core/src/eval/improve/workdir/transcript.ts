// =============================================================================
// One trial's transcript as markdown, for the agentic proposer's workdir.
// Spec: docs/specs/2026-12-19-agentic-proposer.md §3
//
// The rollout log is body-free on purpose, so this reads the session store's
// messages: what the agent said and read, which v1's call list never showed.
// Bounded per part, never per transcript — a cut in the middle of a long
// trial would hide exactly the wandering the proposer is looking for.
//
// Every line goes through the memory graph's secret filter. Real-session
// text is the user's own and an eval tool result can print an environment.
// =============================================================================

import { containsSecret } from "../../../memory/graph/secret-filter.js";
import type { SerializedMessage } from "../../../session/store.js";

export const TRANSCRIPT_LIMITS = {
  /** A tool result past this keeps its head and tail. */
  resultChars: 4000,
  /** Model text (and harness context) past this keeps its head and tail. */
  textChars: 8000,
  argChars: 600,
};

export interface RenderOptions {
  /** Absolute paths that become `~` and `<sandbox>`; the sandbox pattern matches its random suffix. */
  homeDir: string;
  sandboxPrefix: string;
}

/** Head and tail of `s`, with what was dropped in the middle. */
export function cutMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.75);
  const tail = max - head;
  return `${s.slice(0, head)}\n[… ${s.length - max} chars cut …]\n${s.slice(-tail)}`;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function scrub(text: string, o: RenderOptions): string {
  const sandbox = new RegExp(`${escape(o.sandboxPrefix)}[A-Za-z0-9]+`, "g");
  return text
    .replace(sandbox, "<sandbox>")
    .split(o.homeDir)
    .join("~")
    .split("\n")
    .map((line) => (containsSecret(line) ? "[redacted line]" : line))
    .join("\n");
}

function renderPart(part: SerializedMessage["parts"][number]): string {
  switch (part.type) {
    case "image":
      return `[image${part.altText ? `: ${part.altText}` : ""}]`;
    case "code":
      return `\`\`\`${part.language ?? ""}\n${cutMiddle(part.content ?? "", TRANSCRIPT_LIMITS.textChars)}\n\`\`\``;
    case "tool": {
      const args = cutMiddle(JSON.stringify(part.tool?.args ?? {}), TRANSCRIPT_LIMITS.argChars);
      const call = `→ ${part.tool?.name ?? "?"} ${args}`;
      if (part.result === undefined) return `${call}\n← (no result)`;
      const result = cutMiddle(part.result, TRANSCRIPT_LIMITS.resultChars);
      return `${call}\n← (${part.result.length} chars)\n\`\`\`\n${result}\n\`\`\``;
    }
    default:
      return cutMiddle(part.content ?? "", TRANSCRIPT_LIMITS.textChars);
  }
}

export function renderTranscript(messages: readonly SerializedMessage[], o: RenderOptions): string {
  const out = messages.map((m, i) => {
    const who = m.synthetic ? `${m.role} (harness: ${m.synthetic})` : m.role;
    return `### ${i + 1} · ${who}\n\n${m.parts.map(renderPart).join("\n\n")}`;
  });
  return scrub(out.join("\n\n"), o);
}
