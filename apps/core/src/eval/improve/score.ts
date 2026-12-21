// =============================================================================
// One candidate through `eval improve`: checks → search → held-out → ledger.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.4, §6, §7
//
// Budget is checked before each stage (`Budget.refuse`): trials are exact
// (2 sides × cases × trials); dollars are projected (search: twice the
// baseline; held-out: the search stage's real spend scaled by case count).
// A stage the remaining budget cannot cover is never started. What a stage
// actually ran is charged: fewer when it stops early, more by its retries.
//
// A stage runs suite by suite and stops at the first verdict more cases
// cannot undo (`StageVerdict.final`), so a candidate already lost on
// trajectory does not pay for coding. A failure one trial decided
// (`StageVerdict.confirm`) is first re-run at `CONFIRM_TRIALS` per side, once
// per stage; the re-run replaces those cases' 3-trial results.
//
// Ledger entries are written once the outcome is known, one per `eval ab`
// report: rejected → "rejected" with an `auto:` note; survived (or stopped by
// budget after passing search) → null, for a person to decide.
// =============================================================================

import type { AbReport } from "../ab-run.js";
import type { Variant } from "../ab.js";
import { judgeStage, type Stage, type StageVerdict } from "./acceptance.js";
import type { Candidate } from "./candidate.js";
import { checkCandidate, type CheckContext } from "./checks.js";
import type { ImproveDeps, ImproveOptions, ImproveResult } from "./run.js";
import type { CaseMove } from "./manifest.js";
import type { SuiteSplit } from "./split.js";
import { buildVariant, VARIANT_ENV } from "./variant.js";

export type CandidateStatus = "dropped" | "rejected" | "survived" | "budget";

export interface CandidateOutcome {
  n: number;
  candidate: Candidate;
  status: CandidateStatus;
  reason?: string;
  variantPath?: string;
  search?: StageVerdict;
  heldOut?: StageVerdict;
  /** Per search case, what the verdict read (a confirmation re-run replaces the 3-trial row). */
  searchMoves?: CaseMove[];
  /** Undefined once any of its spend was unpriced. */
  spentUsd?: number;
  trials: number;
}

export interface ScoreEnv {
  o: ImproveOptions;
  deps: ImproveDeps;
  ctx: CheckContext;
  splits: SuiteSplit[];
  projection: { searchUsd?: number; searchTrials: number; heldOutTrials: number; heldOutPerSearch: number };
  /** Its `budget` is charged as stages run. */
  result: ImproveResult;
}

/** Trials per side when re-running cases a single trial decided (`StageVerdict.confirm`). */
export const CONFIRM_TRIALS = 10;

// Both sides run the shipped system.md; only the candidate's playbook differs.
const PROMPT_ENV = { FREECODE_APPEND_SYSTEM_FILE: undefined, FREECODE_SYSTEM_FILE: undefined, [VARIANT_ENV]: undefined };

/** Trials a report actually ran: both sides of every case, plus retries. */
function trialsIn(r: AbReport): number {
  return r.cases.reduce((n, c) => n + 2 * r.trials + (c.retried ?? 0), 0);
}

function spentBy(reports: readonly AbReport[]): number | undefined {
  let total = 0;
  for (const c of reports.flatMap((r) => r.cases)) {
    if (c.baseline.costUsd === undefined || c.candidate.costUsd === undefined) return undefined;
    total += c.baseline.costUsd + c.candidate.costUsd;
  }
  return total;
}

/** USD of re-running `cases` at `CONFIRM_TRIALS` per side, from their per-trial cost in `reports`. */
function confirmCost(reports: readonly AbReport[], cases: ReadonlyArray<{ suite: string; id: string }>): number | undefined {
  let total = 0;
  for (const want of cases) {
    const c = reports.find((r) => r.suite === want.suite)?.cases.find((x) => x.id === want.id);
    if (!c) return undefined;
    for (const side of [c.baseline, c.candidate]) {
      if (side.costUsd === undefined || !side.ran) return undefined;
      total += (side.costUsd / side.ran) * CONFIRM_TRIALS;
    }
  }
  return total;
}

export async function scoreCandidate(c: Candidate, n: number, env: ScoreEnv): Promise<CandidateOutcome> {
  const { o, deps, result } = env;
  const out: CandidateOutcome = { n, candidate: c, status: "dropped", spentUsd: 0, trials: 0 };
  const check = checkCandidate(c, env.ctx);
  if (!check.ok) return { ...out, reason: check.reason };

  const { budget } = result;
  const p = env.projection;
  const searchRefused = budget.refuse(p.searchTrials, p.searchUsd);
  if (searchRefused) return { ...out, status: "budget", reason: `search stage ${searchRefused}` };

  out.variantPath = `${o.variantDir}/${o.runId}-${n}.md`;
  const built = buildVariant(c, env.ctx.playbookMd, env.ctx.priorDeltas.map((d) => d.id));
  deps.writeFile(out.variantPath, built.md);
  const playbookDelta = { op: c.delta.op, id: built.id, ...(c.delta.op === "remove" ? {} : { text: c.delta.text }) };
  const baseline: Variant = { model: o.model, env: { ...PROMPT_ENV } };
  const candidate: Variant = { model: o.model, env: { ...PROMPT_ENV, [VARIANT_ENV]: out.variantPath } };
  const saved: Array<{ report: AbReport; path: string; stage: Stage }> = [];

  const runStage = async (stage: Stage, estimate?: number) => {
    const guarded = new Set(env.splits.flatMap((s) => s.guarded.map((id) => `${s.suite}/${id}`)));
    // `judged` is what the verdict reads; `ran` is everything paid for,
    // including the reports a confirmation replaced.
    let judged: AbReport[] = [];
    const ran: AbReport[] = [];
    const run = async (suite: string, only: string[], trials: number) => {
      const report = await deps.runAb({ suite, baseline, candidate, trials, only, retryInfra: o.retryInfra });
      ran.push(report);
      saved.push({ report, path: deps.saveAbReport(report), stage });
      return report;
    };
    let confirmed = false;
    const confirm = async (v: StageVerdict): Promise<StageVerdict> => {
      if (v.pass || !v.confirm || confirmed) return v;
      confirmed = true;
      // Priced from what these cases cost per trial, on top of this stage's
      // spend so far (charged only when the stage ends). Without a dollar
      // estimate, `--max-usd` refused every confirmation.
      const refused = budget.refuse(2 * CONFIRM_TRIALS * v.confirm.length, confirmCost(judged, v.confirm), {
        trials: ran.reduce((t, r) => t + trialsIn(r), 0),
        usd: spentBy(ran),
      });
      if (refused) return (deps.log(`#${n} ${stage}: no confirmation run (${refused})`), v);
      for (const suite of new Set(v.confirm.map((c) => c.suite))) {
        const ids = v.confirm.filter((c) => c.suite === suite).map((c) => c.id);
        judged = judged.map((r) => (r.suite === suite ? { ...r, cases: r.cases.filter((c) => !ids.includes(c.id)) } : r));
        judged.push(await run(suite, ids, CONFIRM_TRIALS));
      }
      const after = judgeStage(stage, judged, guarded);
      deps.log(`#${n} ${stage}: confirmed ${v.confirm.length} case(s) × ${CONFIRM_TRIALS}: ${after.pass ? "cleared" : "stands"}`);
      return after;
    };

    const todo = env.splits.filter((s) => (stage === "search" ? s.search : s.heldOut).length > 0);
    let verdict: StageVerdict | undefined;
    for (const [i, s] of todo.entries()) {
      judged.push(await run(s.suite, stage === "search" ? s.search : s.heldOut, o.trials));
      verdict = await confirm(judgeStage(stage, judged, guarded));
      const skipped = todo.slice(i + 1).map((x) => x.suite);
      if (!verdict.pass && verdict.final && skipped.length) {
        verdict = { ...verdict, reason: `${verdict.reason}; stopped early, not run: ${skipped.join(", ")}` };
        deps.log(`#${n} ${stage}: ${verdict.reason}`);
        break;
      }
    }
    // A failure confirmed only after the last suite (net, cost) gets its run too.
    verdict = await confirm(verdict ?? judgeStage(stage, judged, guarded));
    const spent = spentBy(ran);
    const trials = ran.reduce((t, r) => t + trialsIn(r), 0);
    out.trials += trials;
    out.spentUsd = out.spentUsd === undefined || spent === undefined ? undefined : out.spentUsd + spent;
    budget.charge(trials, spent, estimate);
    return { verdict, spent, judged };
  };

  const search = await runStage("search", p.searchUsd);
  out.search = search.verdict;
  out.searchMoves = search.judged.flatMap((r) =>
    r.cases.map((c) => {
      const side = (s: "baseline" | "candidate") => ({ passed: (c.comparable?.[s] ?? c[s]).passed, turns: (c.comparable?.[s] ?? c[s]).turns });
      return { suite: r.suite, id: c.id, baseline: side("baseline"), candidate: side("candidate") };
    }),
  );
  let note: string;
  if (!search.verdict.pass) {
    out.status = "rejected";
    out.reason = `search: ${search.verdict.reason}`;
    note = `auto: ${out.reason}`;
  } else {
    const estimate = search.spent === undefined ? undefined : search.spent * p.heldOutPerSearch;
    const heldOutRefused = budget.refuse(p.heldOutTrials, estimate);
    if (heldOutRefused) {
      out.status = "budget";
      out.reason = `passed search (${search.verdict.reason}); held-out ${heldOutRefused}`;
      note = `auto: ${out.reason}`;
    } else {
      const heldOut = await runStage("heldOut", estimate);
      out.heldOut = heldOut.verdict;
      out.status = heldOut.verdict.pass ? "survived" : "rejected";
      out.reason = heldOut.verdict.pass
        ? `search ${search.verdict.reason}; held-out ${heldOut.verdict.reason}`
        : `held-out: ${heldOut.verdict.reason}`;
      note = heldOut.verdict.pass
        ? `auto: survived (${out.reason}); confirm on the daily model before keeping (§7)`
        : `auto: ${out.reason}`;
    }
  }

  // An inconclusive stage (trials lost to the provider, e.g. a spent
  // subscription window) is not evidence against the change: leave it open.
  const inconclusive = out.search?.inconclusive || out.heldOut?.inconclusive;
  const verdict = out.status === "rejected" && !inconclusive ? "rejected" : null;
  for (const s of saved) {
    deps.record(c.hypothesis, s.report, s.path, {
      verdict,
      note,
      source: "improve",
      improveRun: o.runId,
      improveStage: s.stage,
      playbookDelta,
    });
  }
  return out;
}
