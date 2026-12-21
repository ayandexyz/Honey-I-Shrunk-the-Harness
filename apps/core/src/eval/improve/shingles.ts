// =============================================================================
// Word runs two texts share: how a candidate is caught quoting an eval case
// (`checks.ts`) or repeating a playbook rule (`delta.ts`).
// =============================================================================

/** Words in a row shared with another text that count as quoting it. */
export const SHINGLE_WORDS = 6;

export type CheckResult = { ok: true } | { ok: false; reason: string };

const words = (t: string) => t.toLowerCase().match(/[a-z0-9_]+/g) ?? [];

export function shingles(text: string): Set<string> {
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
