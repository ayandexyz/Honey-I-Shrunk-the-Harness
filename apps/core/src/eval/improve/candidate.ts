// =============================================================================
// One proposed change to the prompt playbook: a single add, edit or remove.
// Spec: docs/specs/2026-12-22-prompt-playbook.md §3 (was 2026-12-06 §4.2's
// append / replace-section, removed in M3 phase 3).
// =============================================================================

import type { PlaybookDelta } from "./delta.js";
import type { Manifest } from "./manifest.js";

export interface Candidate {
  /** Becomes the ledger hypothesis verbatim. */
  hypothesis: string;
  /** The failure class, in words. */
  pattern: string;
  /** `case:<id>` / `signal:<name>`, as shown in the evidence. */
  evidence: string[];
  delta: PlaybookDelta;
  /** The agentic proposer's claims about this change (`manifest.ts`). */
  manifest?: Manifest;
}

/** The rule text a candidate puts in the prompt; a removal adds none. */
export function candidateText(c: Candidate): string {
  return c.delta.op === "remove" ? "" : c.delta.text;
}

/** "add", "edit pb-0002", "remove pb-0003": how the report and ledger name a delta. */
export function describeDelta(c: Candidate): string {
  return c.delta.op === "add" ? "add" : `${c.delta.op} ${c.delta.id}`;
}
