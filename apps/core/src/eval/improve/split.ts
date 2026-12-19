// =============================================================================
// Search / held-out split for `eval improve`.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §5
//
// The proposer sees only the search split; a candidate must then not regress
// the held-out split. The suites are small (33 trajectory, 17 coding), so a
// proposer that saw every case could write one rule per case and "win".
//
// The split is a hash of the case id, not a stored list: it cannot drift
// between runs, a new case lands somewhere without anyone choosing, and a
// person can reproduce it. The salt is versioned — changing it is a recorded
// decision (the proposer may have learned the held-out set through the
// ledger), never a flag.
// =============================================================================

import { createHash } from "crypto";

export const SPLIT_SALT = "improve-v1";

/** First hash byte below this is held-out: 85/256 ≈ one third. */
const HELD_OUT_BELOW = 85;

export type SplitSide = "search" | "heldOut";

export interface SuiteSplit {
  suite: string;
  search: string[];
  heldOut: string[];
  /** In `evals/quarantine.txt`: in neither side, since a flake scores noise. */
  quarantined: string[];
  /**
   * Search cases in `evals/regression.txt`: a kept change fixed them, so a
   * candidate may not lose a pass on one. A listed held-out case is ignored —
   * a stage-1 reason names its cases, and the next proposer reads it.
   */
  guarded: string[];
}

export function splitSide(suite: string, caseId: string): SplitSide {
  const byte = createHash("sha256")
    .update(`${SPLIT_SALT}|${suite}|${caseId}`)
    .digest()[0];
  return byte < HELD_OUT_BELOW ? "heldOut" : "search";
}

export function splitSuite(
  suite: string,
  caseIds: readonly string[],
  quarantine: ReadonlySet<string>,
  /** `suite/id` keys from `evals/regression.txt`. */
  mustNotRegress: ReadonlySet<string> = new Set(),
): SuiteSplit {
  const out: SuiteSplit = { suite, search: [], heldOut: [], quarantined: [], guarded: [] };
  for (const id of caseIds) {
    if (quarantine.has(id)) out.quarantined.push(id);
    else out[splitSide(suite, id)].push(id);
  }
  out.guarded = out.search.filter((id) => mustNotRegress.has(`${suite}/${id}`));
  return out;
}

/**
 * `text` with every held-out case id replaced. Hand-written ledger notes
 * predate the split and name cases freely (`2026-09-20-trajectory-2` names
 * one); the proposer reads them, so they pass through this first.
 */
export function redactHeldOut(text: string, heldOut: ReadonlySet<string>): string {
  let out = text;
  for (const id of heldOut) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "g"), "<held-out case>");
  }
  return out;
}
