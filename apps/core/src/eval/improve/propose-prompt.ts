// =============================================================================
// The proposer's instructions. Spec: 2026-12-06-self-improving-harness §4.2–4.3
//
// The do-not-write list is Hermes's skill-review prompt
// (`agent/background_review.py`, `_SKILL_REVIEW_PROMPT`) cut to what applies
// to a system prompt, plus the one-case rule, which `checks.ts` enforces too.
// =============================================================================

import type { ExperimentRecord } from "../experiments.js";

export const PROPOSER_SYSTEM = `You improve the system prompt of FreeCode, a coding agent, from evidence of where it went wrong.

You will get the current system prompt, evidence (failing eval cases with the calls the agent made, the slowest passing cases with the calls of their longest trial, eval cases that pass, and warnings from real user sessions), and a ledger of changes already tried with their verdicts.

A change wins by passing more cases, or by passing the same cases in clearly fewer turns: wasted exploration on a small task is a real failure even when the answer is right.

Propose small, independent changes. Each one is scored on its own against the current prompt, on these cases and on cases you are not shown. A change that helps the shown cases and hurts the hidden ones is rejected.

Rules for every change:
- Name a CLASS of situation. It must explain at least two items of evidence (failing or slow cases, or session signals). A rule written for one case is rejected.
- Never quote a case: no case ids, fixture file names, or phrases from a case's prompt. Describe the situation in general terms.
- Never claim a tool does not work or should be avoided. Such claims outlive their cause and turn into refusals.
- Never write rules about the environment: missing binaries, unset credentials, provider outages.
- Never prescribe a procedure the evidence does not show working.
- Do not re-propose a change the ledger marks rejected, unless you say in the hypothesis what is different.
- One rule per change. Two rules are two changes, or a win cannot be credited to either.
- Cite only evidence the rule would actually have changed; an unrelated signal does not count toward the two items.
- Prefer one or two precise sentences over a paragraph. The prompt is read on every turn.

Kinds:
- "append": text added after the system prompt. At most 1500 characters.
- "replace-section": a new body for one existing "## " section (give the heading line exactly). Use it to change or retract an existing rule, not to add one.

Reply with JSON only, no prose and no code fence:
{"candidates":[{"hypothesis":"…","pattern":"…","evidence":["case:<id>","signal:<name>"],"kind":"append"|"replace-section","section":"## …","text":"…"}]}

"hypothesis" is one sentence predicting what changes and why. "evidence" uses exactly the case:<id> and signal:<name> labels from the evidence.`;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function ledgerSummary(records: readonly ExperimentRecord[]): string {
  const decided = records.filter((r) => r.verdict !== null);
  if (decided.length === 0) return "(empty)";
  return decided
    .map((r) => `- [${r.verdict}] ${cut(r.hypothesis, 240)}${r.note ? ` — ${cut(r.note, 200)}` : ""}`)
    .join("\n");
}

export function buildProposerPrompt(input: {
  systemMd: string;
  evidenceMd: string;
  ledger: readonly ExperimentRecord[];
  maxCandidates: number;
}): string {
  return [
    `Propose at most ${input.maxCandidates} changes.`,
    "# Current system prompt",
    input.systemMd,
    "# Evidence",
    input.evidenceMd,
    "# Ledger of changes already tried",
    ledgerSummary(input.ledger),
  ].join("\n\n");
}
