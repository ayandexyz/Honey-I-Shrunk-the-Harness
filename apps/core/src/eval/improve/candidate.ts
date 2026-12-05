// =============================================================================
// One proposed system-prompt change (spec 2026-12-06-self-improving-harness §4.2).
// =============================================================================

export type CandidateKind = "append" | "replace-section";

export interface Candidate {
  /** Becomes the ledger hypothesis verbatim. */
  hypothesis: string;
  /** The failure class, in words. */
  pattern: string;
  /** `case:<id>` / `signal:<name>`, as shown in the evidence. */
  evidence: string[];
  kind: CandidateKind;
  /** `replace-section` only: an existing `## ` heading of system.md. */
  section?: string;
  /** Appended text, or the section's new body (heading excluded). */
  text: string;
}
