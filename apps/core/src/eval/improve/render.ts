// =============================================================================
// Evidence → the markdown the proposer reads, under a hard character budget.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.1
//
// Sections are written in priority order and the budget cuts from the end:
// eval failures first (they are what a candidate is scored on), then the
// slowest passing cases (where a fewer-turns win is), then the passing ids
// (what it must not break), then real-session signals. A cut is
// announced, so the proposer never mistakes a truncated list for a short one.
// =============================================================================

import type { EvidenceKind } from "./checks.js";
import type { CaseEvidence, SignalEvidence } from "./evidence.js";

export const DEFAULT_BUDGET_CHARS = 24_000;

export interface EvidenceInput {
  failing: CaseEvidence[];
  /** Search-split cases that passed every trial, by id. */
  passing: string[];
  /** The passing cases that took the most turns: where an efficiency win is. */
  slow: CaseEvidence[];
  signals: SignalEvidence[];
  /** Real sessions the signals were folded from, and the window. */
  sessionCount: number;
  sinceDays: number;
}

function caseBlock(c: CaseEvidence, label = "Failed trial"): string {
  const lines = [
    `### case:${c.caseId} (${c.suite}) — passed ${c.passed}/${c.ran}, ${c.meanTurns.toFixed(1)} turns on average`,
    "",
    "Prompt:",
    "",
    quote(c.prompt),
  ];
  c.trials.forEach((t, i) => {
    lines.push("", `${label} ${i + 1}: ${t.reason}`);
    if (t.calls.length) lines.push("Calls:", ...t.calls.map((x) => `- ${x}`));
    if (t.denied.length) lines.push("Refused:", ...t.denied.map((x) => `- ${x}`));
    if (t.warnings.length) lines.push(`Loop warnings: ${t.warnings.join(", ")}`);
  });
  return lines.join("\n");
}

function signalBlock(s: SignalEvidence): string {
  const lines = [`### signal:${s.signal} — ${s.occurrences}× in ${s.sessions} session(s)`];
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
    ...input.failing.map((c) => caseBlock(c)),
    `## Passing but slow — the same passes in fewer turns is a win (${input.slow.length})`,
    ...input.slow.map((c) => caseBlock(c, "Longest trial")),
    `## Passing eval cases — must not break (${input.passing.length})`,
    input.passing.map((id) => `case:${id}`).join(", ") || "(none)",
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

/**
 * The labels the proposer may cite, exactly as `renderEvidence` prints them.
 * Built from the full input, so a block the budget cut is still citable — the
 * proposer cannot cite what it never saw, and a cut block it did not see is
 * merely unused.
 */
export function citableFrom(input: EvidenceInput): Map<string, EvidenceKind> {
  const out = new Map<string, EvidenceKind>();
  for (const id of input.passing) out.set(`case:${id}`, "passing");
  for (const c of input.slow) out.set(`case:${c.caseId}`, "slow");
  for (const c of input.failing) out.set(`case:${c.caseId}`, "failing");
  for (const s of input.signals) out.set(`signal:${s.signal}`, "signal");
  return out;
}
