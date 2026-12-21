// =============================================================================
// The prompt playbook: the rules `eval improve` may add, edit or remove, one
// per bullet with a stable id. Pure: parse the file, render it for the model.
// Spec: docs/specs/2026-12-22-prompt-playbook.md §2
//
//   - [pb-0001] When the user names a file, read it first …
//
// Anything that is not a bullet (the header comment, blank lines) is ignored;
// a bullet without a well-formed id is an error, never a silently kept rule.
// =============================================================================

export interface PlaybookRule {
  /** `pb-0001`. Never reused, so a removed id stays dead. */
  id: string;
  text: string;
}

export interface ParsedPlaybook {
  rules: PlaybookRule[];
  /** One line per bullet that could not be read, or a repeated id. */
  errors: string[];
}

export const RULE_ID = /^pb-\d{4}$/;
const BULLET = /^- \[(pb-\d{4})\] (.+)$/;

/** The heading the rules sit under in the prompt. */
export const PLAYBOOK_HEADING = "## Learned rules";

export function parsePlaybook(md: string): ParsedPlaybook {
  const rules: PlaybookRule[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  md.split("\n").forEach((raw, i) => {
    const line = raw.trimEnd();
    if (!line.startsWith("- ")) return;
    const m = BULLET.exec(line);
    if (!m) return void errors.push(`line ${i + 1}: a rule needs an id, as "- [pb-0001] text"`);
    const [, id, text] = m;
    if (seen.has(id)) return void errors.push(`line ${i + 1}: ${id} appears twice`);
    seen.add(id);
    rules.push({ id, text: text.trim() });
  });
  return { rules, errors };
}

/** What the model reads: the heading and plain bullets, ids stripped (§8 Q2). Nothing when empty. */
export function renderPlaybook(rules: readonly PlaybookRule[]): string {
  if (!rules.length) return "";
  return [PLAYBOOK_HEADING, "", ...rules.map((r) => `- ${r.text}`)].join("\n");
}
