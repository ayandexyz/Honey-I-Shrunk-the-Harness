// =============================================================================
// Does a candidate survive a stage? Pure over `eval ab` reports.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §6
//
//   search    must help: net passes ≥ +2, no case down more than one trial,
//             no case from majority-pass to majority-fail
//   held-out  must not hurt: total passes not lower, no majority flip
//
// Both: every trial ran (an infrastructure failure says nothing about the
// change, so the stage is inconclusive and the candidate does not pass), and
// comparable-pair cost within +10%, priced on both sides.
// =============================================================================

import type { AbCaseResult, AbReport } from "../ab-run.js";

export type Stage = "search" | "heldOut";

export const MIN_NET_PASSES = 2;
export const MAX_COST_RATIO = 1.1;

export interface StageVerdict {
  pass: boolean;
  /** Why not, or a one-line summary of the win. */
  reason: string;
  baselinePassed: number;
  candidatePassed: number;
  baselineCostUsd?: number;
  candidateCostUsd?: number;
}

const majority = (passed: number, ran: number) => passed * 2 > ran;

function costs(cases: readonly AbCaseResult[]) {
  let baseline = 0;
  let candidate = 0;
  for (const c of cases) {
    const cmp = c.comparable;
    if (!cmp) return undefined;
    const b = cmp.baseline;
    const k = cmp.candidate;
    if (b.costUsd === undefined || k.costUsd === undefined || b.unpricedTrials || k.unpricedTrials) {
      return undefined;
    }
    baseline += b.costUsd;
    candidate += k.costUsd;
  }
  return { baseline, candidate };
}

export function judgeStage(stage: Stage, reports: readonly AbReport[]): StageVerdict {
  const cases = reports.flatMap((r) => r.cases.map((c) => ({ ...c, trials: r.trials, suite: r.suite })));
  const baselinePassed = cases.reduce((n, c) => n + c.baseline.passed, 0);
  const candidatePassed = cases.reduce((n, c) => n + c.candidate.passed, 0);
  const cost = costs(cases);
  const base = {
    baselinePassed,
    candidatePassed,
    baselineCostUsd: cost?.baseline,
    candidateCostUsd: cost?.candidate,
  };
  const fail = (reason: string): StageVerdict => ({ pass: false, reason, ...base });
  // A held-out reason becomes a ledger note, and the ledger is shown to the
  // next proposer: name search cases, only count held-out ones.
  const names = (list: typeof cases) =>
    stage === "search" ? list.map((c) => `${c.suite}/${c.id}`).join(", ") : `${list.length} held-out case(s)`;

  const short = cases.filter((c) => c.baseline.ran < c.trials || c.candidate.ran < c.trials);
  if (short.length) return fail(`inconclusive: infrastructure failures in ${names(short)}`);

  const flipped = cases.filter(
    (c) => majority(c.baseline.passed, c.baseline.ran) && !majority(c.candidate.passed, c.candidate.ran),
  );
  if (flipped.length) return fail(`majority pass → fail: ${names(flipped)}`);

  const net = candidatePassed - baselinePassed;
  if (stage === "search") {
    const dropped = cases.filter((c) => c.baseline.passed - c.candidate.passed > 1);
    if (dropped.length) return fail(`down by more than one trial: ${names(dropped)}`);
    if (net < MIN_NET_PASSES) return fail(`net passes ${net >= 0 ? "+" : ""}${net}, needs +${MIN_NET_PASSES}`);
  } else if (net < 0) {
    return fail(`held-out passes ${baselinePassed} → ${candidatePassed}`);
  }

  if (!cost) return fail("cost unknown: a side had unpriced trials");
  if (cost.baseline > 0 && cost.candidate > cost.baseline * MAX_COST_RATIO) {
    const pct = Math.round((cost.candidate / cost.baseline - 1) * 100);
    return fail(`cost +${pct}%, over +${Math.round((MAX_COST_RATIO - 1) * 100)}%`);
  }
  return { pass: true, reason: `passes ${baselinePassed} → ${candidatePassed}`, ...base };
}
