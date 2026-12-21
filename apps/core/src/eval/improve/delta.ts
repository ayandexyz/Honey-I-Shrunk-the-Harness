// =============================================================================
// One change to the playbook — add, edit or remove one rule — applied by
// code, never by a model rewriting text it did not name.
// Spec: docs/specs/2026-12-22-prompt-playbook.md §3
// =============================================================================

import { parsePlaybook, renderPlaybook, RULE_ID, type PlaybookRule } from "../../session/playbook.js";
import { sharesRun, type CheckResult } from "./shingles.js";

export type PlaybookDelta =
  | { op: "add"; text: string }
  | { op: "edit"; id: string; text: string }
  | { op: "remove"; id: string };

/** §8 Q3: one rule, and everything the model reads of the playbook. */
export const RULE_MAX_CHARS = 400;
export const PLAYBOOK_MAX_CHARS = 2000;

/**
 * The id an `add` takes: one past every id the file or the ledger has used.
 * A removed rule's id is gone from the file but not from the ledger, which is
 * how it stays dead.
 */
export function nextRuleId(rules: readonly PlaybookRule[], everUsed: Iterable<string> = []): string {
  let max = 0;
  for (const id of [...rules.map((r) => r.id), ...everUsed]) {
    if (RULE_ID.test(id)) max = Math.max(max, Number(id.slice(3)));
  }
  return `pb-${String(max + 1).padStart(4, "0")}`;
}

const ruleLine = (id: string, text: string) => `- [${id}] ${text.trim()}`;
const lineOf = (lines: readonly string[], id: string) => lines.findIndex((l) => l.startsWith(`- [${id}] `));

/**
 * The playbook file with `delta` applied, and the id it touched. Line-based:
 * an edit or remove changes exactly one line, an add appends one, and the
 * header comment and every other rule stay byte for byte.
 */
export function applyDelta(md: string, delta: PlaybookDelta, everUsed: Iterable<string> = []): { md: string; id: string } {
  const lines = md.replace(/\n+$/, "").split("\n");
  if (delta.op === "add") {
    const id = nextRuleId(parsePlaybook(md).rules, everUsed);
    return { md: [...lines, ruleLine(id, delta.text)].join("\n") + "\n", id };
  }
  const at = lineOf(lines, delta.id);
  if (at < 0) throw new Error(`no rule ${delta.id} in the playbook`);
  if (delta.op === "edit") lines[at] = ruleLine(delta.id, delta.text);
  else lines.splice(at, 1);
  return { md: lines.join("\n") + "\n", id: delta.id };
}

/** The delta-only checks; the evidence and overfit rules stay in `checkCandidate`. */
export function checkDelta(delta: PlaybookDelta, md: string): CheckResult {
  const fail = (reason: string): CheckResult => ({ ok: false, reason });
  const { rules } = parsePlaybook(md);
  const target = delta.op === "add" ? undefined : rules.find((r) => r.id === delta.id);
  if (delta.op !== "add" && !target) return fail(`no rule ${delta.id} in the playbook`);

  if (delta.op !== "remove") {
    const text = delta.text.trim();
    if (!text) return fail("an empty rule");
    if (text.includes("\n")) return fail("a rule is one line");
    if (text.length > RULE_MAX_CHARS) return fail(`rule is ${text.length} chars, over ${RULE_MAX_CHARS}`);
    if (delta.op === "edit" && text === target!.text) return fail(`a no-op: ${delta.id} already says this`);
    // An add that repeats an existing rule should have been an edit of it
    // (ACE dedups by embedding; a shared 6-word run is what we can see).
    const twin = delta.op === "add" ? rules.find((r) => sharesRun(r.text, text)) : undefined;
    if (twin) return fail(`near-duplicate of ${twin.id}: propose an edit of it instead`);
  }

  const after = parsePlaybook(applyDelta(md, delta).md).rules;
  const size = renderPlaybook(after).length;
  if (size > PLAYBOOK_MAX_CHARS) {
    return fail(`the playbook would be ${size} chars, over ${PLAYBOOK_MAX_CHARS}: remove or merge a rule first`);
  }
  return { ok: true };
}
