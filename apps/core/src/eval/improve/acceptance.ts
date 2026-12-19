// =============================================================================
// Does a candidate survive a stage? Pure over `eval ab` reports.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §6
//
//   search    must help: net passes ≥ +2 — or, with net passes ≥ 0, at least
//             10% fewer turns (an efficiency win: the real sessions' failure
//             was wandering, not wrong answers) — no case down more than one
//             trial, no case from majority-pass to majority-fail, and no pass
//             lost on a regression-set case (`regression.ts`)
//   held-out  must not hurt: total passes not lower, no majority flip, turns
//             up no more than 10%
//
// Both: every trial ran (an infrastructure failure says nothing about the
// change, so the stage is inconclusive and the candidate does not pass —
// unless it fails even with every lost trial counted its way), and
// comparable-pair cost within +10%. When either side is unpriced (a
// subscription login has no per-call price), comparable-pair TOKENS stand in:
// cheaper to measure than to guess, and never a dollar figure dressed up.
//
// A failure that one more candidate pass would clear carries `confirm`: with
// 3 trials a 2/3 → 1/3 flip is one coin toss, so the caller re-runs those
// cases before the verdict stands.
// =============================================================================

import type { AbCaseResult, AbReport } from "../ab-run.js";

export type Stage = "search" | "heldOut";

export const MIN_NET_PASSES = 2;
export const MAX_COST_RATIO = 1.1;
/** An efficiency win: comparable-pair turns at or below this share of the baseline's. */
export const MAX_EFFICIENT_TURNS_RATIO = 0.9;
/** Turns the held-out stage tolerates before calling a candidate harmful. */
export const MAX_TURNS_RATIO = 1.1;

export interface StageVerdict {
  pass: boolean;
  /** Failed because trials did not all run — says nothing about the change. */
  inconclusive?: true;
  /**
   * Failed for a reason more cases cannot undo (a lost trial, a majority
   * flip, a case down by more than one), so the rest of the stage is skipped.
   * Net passes and cost are not final: a later suite can still move them.
   */
  final?: true;
  /**
   * The failure rests on cases one more candidate pass would clear, so a
   * single trial decided it: re-run these before believing it (`score.ts`).
   */
  confirm?: Array<{ suite: string; id: string }>;
  /** Why not, or a one-line summary of the win. */
  reason: string;
  baselinePassed: number;
  candidatePassed: number;
  baselineCostUsd?: number;
  candidateCostUsd?: number;
  /** What the +10% rule compared. */
  costBasis: "usd" | "tokens";
  baselineTokens: number;
  candidateTokens: number;
  /** Comparable-pair model turns, both sides. */
  baselineTurns: number;
  candidateTurns: number;
  /** How a passing search stage won. */
  win?: "passes" | "turns";
}

const majority = (passed: number, ran: number) => passed * 2 > ran;

function sum(cases: readonly AbCaseResult[], field: "tokens" | "turns") {
  let baseline = 0;
  let candidate = 0;
  for (const c of cases) {
    baseline += (c.comparable?.baseline ?? c.baseline)[field];
    candidate += (c.comparable?.candidate ?? c.candidate)[field];
  }
  return { baseline, candidate };
}

const pct = (was: number, now: number) => `${now >= was ? "+" : "−"}${Math.round(Math.abs(now / was - 1) * 100)}%`;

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

type Row = AbCaseResult & { trials: number; suite: string };

/** Lost trials counted the candidate's way: its own as passes, the baseline's as failures. */
function inCandidateFavour(c: Row): Row {
  const lost = c.trials - c.candidate.ran;
  return {
    ...c,
    baseline: { ...c.baseline, ran: c.trials },
    candidate: { ...c.candidate, passed: c.candidate.passed + lost, ran: c.trials },
  };
}

/** `guarded`: `suite/id` keys of regression-set search cases (`SuiteSplit.guarded`). */
export function judgeStage(
  stage: Stage,
  reports: readonly AbReport[],
  guarded: ReadonlySet<string> = new Set(),
): StageVerdict {
  const cases: Row[] = reports.flatMap((r) => r.cases.map((c) => ({ ...c, trials: r.trials, suite: r.suite })));
  const short = cases.filter((c) => c.baseline.ran < c.trials || c.candidate.ran < c.trials);
  if (!short.length) return judgeRows(stage, cases, guarded);

  // A lost trial says nothing about the change — unless the change fails
  // even with every lost trial counted its way, in which case nothing the
  // lost trials could have said would save it (run 2's #2: 99 → 97).
  const actual = judgeRows(stage, cases, guarded);
  const best = judgeRows(stage, cases.map(inCandidateFavour), guarded);
  const numbers = { ...actual, pass: false, reason: "" };
  if (!best.pass) {
    return { ...numbers, reason: `${best.reason} (even counting lost trials its way)`, final: true, confirm: best.confirm };
  }
  const where = stage === "search" ? short.map((c) => `${c.suite}/${c.id}`).join(", ") : `${short.length} held-out case(s)`;
  return { ...numbers, reason: `inconclusive: infrastructure failures in ${where}`, inconclusive: true, final: true };
}

function judgeRows(stage: Stage, cases: readonly Row[], guarded: ReadonlySet<string>): StageVerdict {
  const baselinePassed = cases.reduce((n, c) => n + c.baseline.passed, 0);
  const candidatePassed = cases.reduce((n, c) => n + c.candidate.passed, 0);
  const cost = costs(cases);
  const tok = sum(cases, "tokens");
  const turns = sum(cases, "turns");
  const base = {
    baselinePassed,
    candidatePassed,
    baselineCostUsd: cost?.baseline,
    candidateCostUsd: cost?.candidate,
    costBasis: cost ? ("usd" as const) : ("tokens" as const),
    baselineTokens: tok.baseline,
    candidateTokens: tok.candidate,
    baselineTurns: turns.baseline,
    candidateTurns: turns.candidate,
  };
  const fail = (reason: string): StageVerdict => ({ pass: false, reason, ...base });
  // A held-out reason becomes a ledger note, and the ledger is shown to the
  // next proposer: name search cases, only count held-out ones.
  const names = (list: readonly Row[]) =>
    stage === "search" ? list.map((c) => `${c.suite}/${c.id}`).join(", ") : `${list.length} held-out case(s)`;
  // Failing cases one more candidate pass would clear: worth a confirmation
  // run before a single trial decides the verdict (`confirm`).
  const confirmable = (failing: readonly Row[], cleared: (c: Row) => boolean) =>
    failing.every(cleared) ? { confirm: failing.map((c) => ({ suite: c.suite, id: c.id })) } : {};

  const flipped = cases.filter(
    (c) => majority(c.baseline.passed, c.baseline.ran) && !majority(c.candidate.passed, c.candidate.ran),
  );
  if (flipped.length) {
    return {
      ...fail(`majority pass → fail: ${names(flipped)}`),
      final: true,
      ...confirmable(flipped, (c) => majority(c.candidate.passed + 1, c.candidate.ran)),
    };
  }

  const net = candidatePassed - baselinePassed;
  const fewerTurns = turns.baseline > 0 && turns.candidate <= turns.baseline * MAX_EFFICIENT_TURNS_RATIO;
  let win: StageVerdict["win"];
  if (stage === "search") {
    const slipped = cases.filter((c) => guarded.has(`${c.suite}/${c.id}`) && c.candidate.passed < c.baseline.passed);
    if (slipped.length) {
      return {
        ...fail(`regression-set case lost a pass: ${names(slipped)}`),
        final: true,
        ...confirmable(slipped, (c) => c.candidate.passed + 1 >= c.baseline.passed),
      };
    }
    const dropped = cases.filter((c) => c.baseline.passed - c.candidate.passed > 1);
    if (dropped.length) {
      return {
        ...fail(`down by more than one trial: ${names(dropped)}`),
        final: true,
        ...confirmable(dropped, (c) => c.baseline.passed - (c.candidate.passed + 1) <= 1),
      };
    }
    if (net >= MIN_NET_PASSES) win = "passes";
    else if (net >= 0 && fewerTurns) win = "turns";
    else {
      const turnsNote = turns.baseline > 0 ? `, turns ${pct(turns.baseline, turns.candidate)}` : "";
      return fail(
        `net passes ${net >= 0 ? "+" : ""}${net}${turnsNote}: needs +${MIN_NET_PASSES}, or no loss and ` +
          `${Math.round((1 - MAX_EFFICIENT_TURNS_RATIO) * 100)}% fewer turns`,
      );
    }
  } else if (net < 0) {
    const worse = cases.filter((c) => c.candidate.passed < c.baseline.passed);
    return { ...fail(`held-out passes ${baselinePassed} → ${candidatePassed}`), ...(net === -1 ? confirmable(worse, () => true) : {}) };
  }

  if (stage === "heldOut" && turns.baseline > 0 && turns.candidate > turns.baseline * MAX_TURNS_RATIO) {
    return fail(`held-out turns ${pct(turns.baseline, turns.candidate)}, over +${Math.round((MAX_TURNS_RATIO - 1) * 100)}%`);
  }
  const [was, now, label] = cost ? [cost.baseline, cost.candidate, "cost"] : [tok.baseline, tok.candidate, "tokens"];
  if (was > 0 && now > was * MAX_COST_RATIO) {
    return fail(`${label} ${pct(was, now)}, over +${Math.round((MAX_COST_RATIO - 1) * 100)}%`);
  }
  const turnsNote = turns.baseline > 0 ? `, turns ${pct(turns.baseline, turns.candidate)}` : "";
  return { pass: true, reason: `passes ${baselinePassed} → ${candidatePassed}${turnsNote}`, ...base, ...(win ? { win } : {}) };
}
