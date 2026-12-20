// =============================================================================
// A candidate's manifest (AHE): what the proposer claims about its own change,
// checked against what the search stage measured. A record, not a gate — AHE's
// predictions were 34% precise.
// Spec: docs/specs/2026-12-19-agentic-proposer.md §5
// =============================================================================

export interface Manifest {
  rootCause: string;
  /** Search case ids it predicts it fixes or speeds up. */
  targets: string[];
  /** Search case ids it might break. */
  atRisk: string[];
  /** Workdir paths it says it read. */
  readFiles: string[];
  /** `readFiles` the agent's `read` calls never opened (`flagUnread`). */
  unread?: string[];
}

export interface CaseMove {
  suite: string;
  id: string;
  baseline: { passed: number; turns: number };
  candidate: { passed: number; turns: number };
}

export interface ManifestCheck {
  /** Targets that gained a pass, or kept their passes in fewer turns. */
  hit: string[];
  /** Targets that did not move, or were not run (a stage stopped early). */
  missed: string[];
  /** At-risk cases that lost a pass, as predicted. */
  foreseen: string[];
  /** Cases that lost a pass without being named at risk. */
  unforeseen: string[];
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
/** `case:<id>`, also from `case:<suite>/<id>` (the workdir's folder path); ids never contain "/". */
export const caseLabel = (label: string) => label.trim().replace(/^case:[^/\s]+\//, "case:");
const caseId = (label: string) => caseLabel(label).replace(/^case:/, "");

/** The manifest, or a reason it was left off. Never fails the candidate itself. */
export function parseManifest(v: unknown): Manifest | string {
  if (!v || typeof v !== "object") return "manifest is not an object";
  const o = v as Record<string, unknown>;
  if (typeof o.rootCause !== "string" || !o.rootCause.trim()) return "manifest without rootCause";
  for (const k of ["targets", "atRisk", "readFiles"] as const) {
    if (o[k] !== undefined && !strings(o[k])) return `manifest ${k} is not a list of strings`;
  }
  return {
    rootCause: o.rootCause.trim(),
    targets: ((o.targets as string[] | undefined) ?? []).map(caseId),
    atRisk: ((o.atRisk as string[] | undefined) ?? []).map(caseId),
    readFiles: ((o.readFiles as string[] | undefined) ?? []).map((f) => f.trim().replace(/^\.\//, "")),
  };
}

/**
 * Keeps only search case ids. Returns how many were dropped, never which:
 * a name the proposer guessed could be a held-out one, and this count lands
 * in the report.
 */
export function keepSearchIds(m: Manifest, search: ReadonlySet<string>): { manifest: Manifest; dropped: number } {
  const targets = m.targets.filter((id) => search.has(id));
  const atRisk = m.atRisk.filter((id) => search.has(id));
  return { manifest: { ...m, targets, atRisk }, dropped: m.targets.length + m.atRisk.length - targets.length - atRisk.length };
}

export function flagUnread(m: Manifest, read: readonly string[]): Manifest {
  const opened = new Set(read.map((f) => f.replace(/^\.\//, "")));
  const unread = m.readFiles.filter((f) => !opened.has(f));
  return unread.length ? { ...m, unread } : m;
}

export function checkManifest(m: Manifest, moves: readonly CaseMove[]): ManifestCheck {
  const byId = new Map(moves.map((c) => [c.id, c]));
  const better = (c: CaseMove) =>
    c.candidate.passed > c.baseline.passed || (c.candidate.passed === c.baseline.passed && c.candidate.turns < c.baseline.turns);
  const lost = moves.filter((c) => c.candidate.passed < c.baseline.passed).map((c) => c.id);
  const risk = new Set(m.atRisk);
  return {
    hit: m.targets.filter((id) => byId.has(id) && better(byId.get(id)!)),
    missed: m.targets.filter((id) => !byId.has(id) || !better(byId.get(id)!)),
    foreseen: lost.filter((id) => risk.has(id)),
    unforeseen: lost.filter((id) => !risk.has(id)),
  };
}

export function renderManifest(m: Manifest, check: ManifestCheck | undefined): string[] {
  const list = (xs: readonly string[]) => (xs.length ? xs.join(", ") : "none");
  return [
    `- root cause: ${m.rootCause}`,
    `- predicted: targets ${list(m.targets)}; at risk ${list(m.atRisk)}`,
    ...(check
      ? [
          `- outcome: targets hit ${check.hit.length}/${m.targets.length} (${list(check.hit)}); ` +
            `losses foreseen ${list(check.foreseen)}, not foreseen ${list(check.unforeseen)}`,
        ]
      : ["- outcome: search not run"]),
    ...(m.unread ? [`- cited but never read: ${m.unread.join(", ")}`] : []),
  ];
}

/**
 * After proposing: manifests keep search ids only, and get their unread
 * citations flagged when the agent's reads are known. Returns lines for
 * `proposeErrors`.
 */
export function settleManifests(
  candidates: Array<{ manifest?: Manifest }>,
  search: ReadonlySet<string>,
  read: readonly string[] | undefined,
): string[] {
  const notes: string[] = [];
  candidates.forEach((c, i) => {
    if (!c.manifest) return;
    const kept = keepSearchIds(c.manifest, search);
    if (kept.dropped) notes.push(`candidate ${i + 1}: manifest named ${kept.dropped} case(s) outside the search split, dropped`);
    c.manifest = read ? flagUnread(kept.manifest, read) : kept.manifest;
  });
  return notes;
}
