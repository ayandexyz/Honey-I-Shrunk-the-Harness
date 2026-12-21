// =============================================================================
// Keeping a survivor: write the playbook exactly as an experiment scored it.
// Spec: docs/specs/2026-12-22-prompt-playbook.md §5
//
// A person runs this (nothing auto-merges, roadmap §2). The experiment's
// variant file is the whole playbook it ran; re-applying its recorded delta
// to today's playbook must reproduce that file byte for byte, or the playbook
// has moved since and the scored result no longer describes what would ship.
// =============================================================================

import type { ExperimentRecord } from "../experiments.js";
import { applyDelta, type PlaybookDelta } from "./delta.js";
import { VARIANT_ENV } from "./variant.js";

export type ApplyResult = { ok: true; md: string; id: string; op: PlaybookDelta["op"] } | { ok: false; reason: string };

/** The delta an entry recorded, as `applyDelta` takes it. */
export function recordedDelta(r: ExperimentRecord): PlaybookDelta | undefined {
  const d = r.playbookDelta;
  if (!d) return undefined;
  if (d.op === "remove") return { op: "remove", id: d.id };
  return d.text === undefined ? undefined : d.op === "add" ? { op: "add", text: d.text } : { op: "edit", id: d.id, text: d.text };
}

/**
 * The rule ids the ledger held when `record`'s run began: what scoring passed
 * as `everUsed` (`checkContextFor` reads the ledger once, before scoring), so
 * an add is re-applied with the id it was scored with, not one past it.
 */
export function idsUsedBefore(ledger: readonly ExperimentRecord[], record: ExperimentRecord): string[] {
  const start = ledger
    .filter((r) => record.improveRun !== undefined && r.improveRun === record.improveRun)
    .reduce((min, r) => (r.ranAt < min ? r.ranAt : min), record.ranAt);
  return ledger.filter((r) => r.playbookDelta && r.ranAt < start).map((r) => r.playbookDelta!.id);
}

/** Where the candidate side's playbook file was, as the ledger recorded it. */
export function variantPathOf(r: ExperimentRecord): string | undefined {
  const v = r.sides?.candidate?.[`env:${VARIANT_ENV}`];
  return typeof v === "string" && v !== "<unset>" ? v : undefined;
}

export function applyRecord(o: {
  record: ExperimentRecord;
  /** Today's playbook.md. */
  current: string;
  /** The variant file the experiment ran, or undefined when it is gone. */
  variant: string | undefined;
  /** Every rule id the ledger has used, so an add lands on the id it was scored with. */
  everUsed: Iterable<string>;
}): ApplyResult {
  const { record } = o;
  const fail = (reason: string): ApplyResult => ({ ok: false, reason });
  const delta = recordedDelta(record);
  if (!delta) return fail(`${record.id} records no playbook delta (it is not an M3 eval improve entry)`);
  if (record.verdict === "rejected") return fail(`${record.id} was rejected; only a survivor is kept`);
  if (o.variant === undefined) return fail(`the variant file for ${record.id} is gone, so what was scored cannot be checked: re-run it`);
  let applied: { md: string; id: string };
  try {
    applied = applyDelta(o.current, delta, o.everUsed);
  } catch (err) {
    return fail(`${(err as Error).message}: the playbook has changed since ${record.id} ran`);
  }
  if (applied.md !== o.variant) {
    return fail(`the playbook has changed since ${record.id} ran, so applying it now would ship text that was never scored: re-run it`);
  }
  return { ok: true, md: applied.md, id: applied.id, op: delta.op };
}
