// =============================================================================
// The proposer's instructions. Spec: 2026-12-06-self-improving-harness §4.2–4.3
//
// The do-not-write list is Hermes's skill-review prompt
// (`agent/background_review.py`, `_SKILL_REVIEW_PROMPT`) cut to what applies
// to a system prompt, plus the one-case rule, which `checks.ts` enforces too.
// =============================================================================

import { parsePlaybook } from "../../session/playbook.js";
import type { ExperimentRecord } from "../experiments.js";
import { historyLine, ruleHistory } from "./history.js";

export const PROPOSER_SYSTEM = `You improve the system prompt of FreeCode, a coding agent, from evidence of where it went wrong.

The part you may change is its playbook: a short list of learned rules, each with an id, shown to the agent after the rest of the system prompt. The rest of the system prompt is context only; you cannot change it.

You will get the current system prompt, the current playbook, evidence (failing eval cases with the calls the agent made, the slowest passing cases with the calls of their longest trial, eval cases that pass, and warnings from real user sessions), and a ledger of changes already tried with their verdicts.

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
- A rule is one line of at most 400 characters. The whole playbook stays under 2000; when it is full, remove or merge a rule before adding one.
- A rule that repeats one already in the playbook is rejected: edit that rule instead.
- Cite only evidence the rule would actually have changed; an unrelated signal does not count toward the two items.
- Prefer one or two precise sentences over a paragraph. The prompt is read on every turn.

Each change is one delta on the playbook:
- {"op":"add","text":"…"}: a new rule.
- {"op":"edit","id":"pb-0003","text":"…"}: new wording for an existing rule.
- {"op":"remove","id":"pb-0003"}: drop a rule. A removal that keeps every pass and saves turns or tokens wins like anything else, so propose one for a rule the evidence shows is not helping.

Reply with JSON only, no prose and no code fence:
{"candidates":[{"hypothesis":"…","pattern":"…","evidence":["case:<id>","signal:<name>"],"delta":{"op":"add","text":"…"}}]}

"hypothesis" is one sentence predicting what changes and why. "evidence" uses exactly the case:<id> and signal:<name> labels from the evidence.`;

/**
 * The rules with their ids (the proposer edits by id) and, when the ledger is
 * given, each one's history: a rule that has not helped in a while is a fair
 * `remove` (spec 2026-12-22-prompt-playbook §4).
 */
export function playbookForProposer(md: string, ledger: readonly ExperimentRecord[] = []): string {
  const { rules } = parsePlaybook(md);
  if (!rules.length) return "(empty: no rules yet)";
  const history = new Map(ruleHistory(ledger, md).map((h) => [h.id, h]));
  return rules.map((r) => `- [${r.id}] ${r.text}${ledger.length ? `\n  (${historyLine(history.get(r.id)!)})` : ""}`).join("\n");
}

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
  playbookMd: string;
  evidenceMd: string;
  ledger: readonly ExperimentRecord[];
  maxCandidates: number;
}): string {
  return [
    `Propose at most ${input.maxCandidates} changes.`,
    "# Current system prompt (context only)",
    input.systemMd,
    "# Current playbook (what you may change)",
    playbookForProposer(input.playbookMd, input.ledger),
    "# Evidence",
    input.evidenceMd,
    "# Ledger of changes already tried",
    ledgerSummary(input.ledger),
  ].join("\n\n");
}
