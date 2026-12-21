// =============================================================================
// Static checks on a proposed prompt change — run before any eval spend.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.4
//
// The overfit tripwire is checked against EVERY case, held-out included, and
// its reason never says which case matched: a reason that named a held-out
// case would leak it to whoever reads the report back into a proposer.
// =============================================================================

import type { Candidate } from "./candidate.js";
import { buildVariant, sectionBodies } from "./variant.js";

export const APPEND_MAX_CHARS = 1500;
/** Words in a row shared with a case's text that count as quoting it. */
export const SHINGLE_WORDS = 6;
/**
 * Fixture names too generic to mean a case: a rule about AGENTS.md or
 * package.json is about every repo.
 */
const COMMON_FILES = new Set([
  "package.json", "readme.md", "agents.md", "claude.md", "tsconfig.json", ".gitignore",
]);

export type EvidenceKind = "failing" | "slow" | "passing" | "signal";

export interface CaseText {
  id: string;
  /** Prompt, follow-ups, earlier sessions' prompts. */
  texts: string[];
  /** Fixture paths (`EvalCase.files` keys). */
  files: string[];
}

export interface CheckContext {
  /** All cases of the suites in the run, held-out included. */
  cases: CaseText[];
  /** What the proposer was shown: `case:<id>` / `signal:<name>` → kind. */
  citable: ReadonlyMap<string, EvidenceKind>;
  systemMd: string;
  /** Contents of every variant file the ledger already ran. */
  priorVariants: string[];
}

export type CheckResult = { ok: true } | { ok: false; reason: string };

const words = (t: string) => t.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
const normalise = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

function shingles(text: string): Set<string> {
  const w = words(text);
  const out = new Set<string>();
  for (let i = 0; i + SHINGLE_WORDS <= w.length; i++) out.add(w.slice(i, i + SHINGLE_WORDS).join(" "));
  return out;
}

/** Two texts share a run of `SHINGLE_WORDS` words: one quotes the other. */
export function sharesRun(a: string, b: string): boolean {
  const mine = shingles(a);
  return [...shingles(b)].some((s) => mine.has(s));
}

function quotesACase(text: string, cases: readonly CaseText[]): boolean {
  const lower = text.toLowerCase();
  const mine = shingles(text);
  return cases.some(
    (c) =>
      lower.includes(c.id.toLowerCase()) ||
      c.files.some((f) => {
        const name = f.split("/").pop()!.toLowerCase();
        return !COMMON_FILES.has(name) && (lower.includes(f.toLowerCase()) || lower.includes(name));
      }) ||
      c.texts.some((t) => [...shingles(t)].some((s) => mine.has(s))),
  );
}

export function checkCandidate(c: Candidate, ctx: CheckContext): CheckResult {
  if (c.kind === "append" && c.text.length > APPEND_MAX_CHARS) {
    return { ok: false, reason: `append is ${c.text.length} chars, over ${APPEND_MAX_CHARS}` };
  }
  if (c.kind === "replace-section") {
    const old = sectionBodies(ctx.systemMd).get(c.section ?? "");
    if (old === undefined) return { ok: false, reason: `no section "${c.section}" in system.md` };
    if (c.text.length > old.length + APPEND_MAX_CHARS) {
      return { ok: false, reason: `replacement grows the section by over ${APPEND_MAX_CHARS} chars` };
    }
  }

  const cited = [...new Set(c.evidence)];
  const unknown = cited.filter((e) => !ctx.citable.has(e));
  if (unknown.length) return { ok: false, reason: `cites evidence it was not shown: ${unknown.join(", ")}` };
  const problems = cited.filter((e) => ctx.citable.get(e) !== "passing");
  if (problems.length < 2) {
    return { ok: false, reason: "a rule for one case: needs two failing or slow cases or signals (§4.3)" };
  }

  if (quotesACase(c.text, ctx.cases)) {
    return { ok: false, reason: "overfit tripwire: quotes an eval case (id, fixture or prompt text)" };
  }

  const built = normalise(buildVariant(c, ctx.systemMd));
  if (ctx.priorVariants.some((p) => normalise(p) === built)) {
    return { ok: false, reason: "already run: the ledger has this exact variant" };
  }
  return { ok: true };
}
