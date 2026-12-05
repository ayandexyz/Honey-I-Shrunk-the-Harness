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
): SuiteSplit {
  const out: SuiteSplit = { suite, search: [], heldOut: [], quarantined: [] };
  for (const id of caseIds) {
    if (quarantine.has(id)) out.quarantined.push(id);
    else out[splitSide(suite, id)].push(id);
  }
  return out;
}
