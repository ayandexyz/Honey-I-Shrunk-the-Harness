// =============================================================================
// Evidence → the markdown the proposer reads, under a hard character budget.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.1
//
// Sections are written in priority order and the budget cuts from the end:
// eval failures first (they are what a candidate is scored on), then the
// passing ids (what it must not break), then real-session signals. A cut is
// announced, so the proposer never mistakes a truncated list for a short one.
// =============================================================================

import type { CaseEvidence, SignalEvidence } from "./evidence.js";

export const DEFAULT_BUDGET_CHARS = 24_000;

export interface EvidenceInput {
  failing: CaseEvidence[];
  /** Search-split cases that passed every trial, by id. */
  passing: string[];
  signals: SignalEvidence[];
  /** Real sessions the signals were folded from, and the window. */
  sessionCount: number;
  sinceDays: number;
}

function caseBlock(c: CaseEvidence): string {
  const lines = [`### ${c.suite}/${c.caseId} — passed ${c.passed}/${c.ran}`, "", "Prompt:", "", quote(c.prompt)];
  c.trials.forEach((t, i) => {
    lines.push("", `Failed trial ${i + 1}: ${t.reason}`);
    if (t.calls.length) lines.push("Calls:", ...t.calls.map((x) => `- ${x}`));
    if (t.denied.length) lines.push("Refused:", ...t.denied.map((x) => `- ${x}`));
    if (t.warnings.length) lines.push(`Loop warnings: ${t.warnings.join(", ")}`);
  });
  return lines.join("\n");
}

function signalBlock(s: SignalEvidence): string {
  const lines = [`### ${s.signal} — ${s.occurrences}× in ${s.sessions} session(s)`];
  s.examples.forEach((calls, i) => {
    lines.push("", `Example ${i + 1}, calls before it:`, ...calls.map((x) => `- ${x}`));
  });
  return lines.join("\n");
}

function quote(text: string): string {
  return text.split("\n").map((l) => `> ${l}`).join("\n");
}

export function renderEvidence(input: EvidenceInput, budget = DEFAULT_BUDGET_CHARS): string {
  const blocks: string[] = [
    `## Failing eval cases (${input.failing.length})`,
    ...input.failing.map(caseBlock),
    `## Passing eval cases — must not break (${input.passing.length})`,
    input.passing.join(", ") || "(none)",
    `## Real sessions — ${input.sessionCount} in the last ${input.sinceDays} days`,
    ...(input.signals.length ? input.signals.map(signalBlock) : ["(no warnings or refusals)"]),
  ];
  let out = "";
  for (let i = 0; i < blocks.length; i++) {
    const next = (out ? "\n\n" : "") + blocks[i];
    // 100 chars held back for the notice, so the result never exceeds `budget`.
    if (out.length + next.length > budget - 100) {
      return `${out}\n\n[evidence truncated: ${blocks.length - i} more block(s) over the ${budget}-char budget]`;
    }
    out += next;
  }
  return out;
}
