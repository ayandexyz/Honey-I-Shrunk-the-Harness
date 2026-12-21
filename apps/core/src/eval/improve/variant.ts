// =============================================================================
// A candidate → the playbook file the candidate side of `eval ab` loads, via
// FREECODE_PLAYBOOK_FILE. The shipped playbook with the one delta applied;
// system.md is not touched (spec 2026-12-22-prompt-playbook.md §2–3).
// =============================================================================

import type { Candidate } from "./candidate.js";
import { applyDelta } from "./delta.js";

export const VARIANT_ENV = "FREECODE_PLAYBOOK_FILE";

/** `everUsed`: every rule id the ledger has seen, so an add never reuses a removed id. */
export function buildVariant(c: Candidate, playbookMd: string, everUsed: Iterable<string> = []): { md: string; id: string } {
  return applyDelta(playbookMd, c.delta, everUsed);
}
