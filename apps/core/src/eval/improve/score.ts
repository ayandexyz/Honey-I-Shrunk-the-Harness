// =============================================================================
// One candidate through `eval improve`: checks → search → held-out → ledger.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.4, §6, §7
//
// Budget is checked before each stage against a projection (search: twice
// the baseline, both sides run the same trials; held-out: the search stage's
// real spend scaled by case count), so a stage is never started that the
// remaining budget cannot cover.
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
import type { SuiteSplit } from "./split.js";
import { buildVariant, variantEnv } from "./variant.js";

export type CandidateStatus = "dropped" | "rejected" | "survived" | "budget";

export interface CandidateOutcome {
  n: number;
  candidate: Candidate;
  status: CandidateStatus;
  reason?: string;
  variantPath?: string;
  search?: StageVerdict;
  heldOut?: StageVerdict;
  spentUsd: number;
}

export interface ScoreEnv {
  o: ImproveOptions;
  deps: ImproveDeps;
  ctx: CheckContext;
  splits: SuiteSplit[];
  projection: { search: number; heldOutPerSearchUsd: number };
  /** Its `spentUsd` is advanced as stages run. */
  result: ImproveResult;
}

const PROMPT_ENV = { FREECODE_APPEND_SYSTEM_FILE: undefined, FREECODE_SYSTEM_FILE: undefined };
const usd = (n: number) => `$${n.toFixed(2)}`;

function spentBy(reports: readonly AbReport[]): number | undefined {
  let total = 0;
  for (const c of reports.flatMap((r) => r.cases)) {
    if (c.baseline.costUsd === undefined || c.candidate.costUsd === undefined) return undefined;
    total += c.baseline.costUsd + c.candidate.costUsd;
  }
  return total;
}

export async function scoreCandidate(c: Candidate, n: number, env: ScoreEnv): Promise<CandidateOutcome> {
  const { o, deps, result } = env;
  const out: CandidateOutcome = { n, candidate: c, status: "dropped", spentUsd: 0 };
  const check = checkCandidate(c, env.ctx);
  if (!check.ok) return { ...out, reason: check.reason };

  const left = () => o.maxUsd - result.spentUsd;
  if (env.projection.search > left()) {
    return { ...out, status: "budget", reason: `search stage needs ~${usd(env.projection.search)}, ${usd(left())} left` };
  }

  out.variantPath = `${o.variantDir}/${o.runId}-${n}.md`;
  deps.writeFile(out.variantPath, buildVariant(c, env.ctx.systemMd));
  const baseline: Variant = { model: o.model, env: { ...PROMPT_ENV } };
  const candidate: Variant = { model: o.model, env: { ...PROMPT_ENV, [variantEnv(c)]: out.variantPath } };
  const saved: Array<{ report: AbReport; path: string; stage: Stage }> = [];

  const runStage = async (stage: Stage, estimate: number) => {
    const reports: AbReport[] = [];
    for (const s of env.splits) {
      const only = stage === "search" ? s.search : s.heldOut;
      if (only.length === 0) continue;
      const report = await deps.runAb({ suite: s.suite, baseline, candidate, trials: o.trials, only });
      reports.push(report);
      saved.push({ report, path: deps.saveAbReport(report), stage });
    }
    // Unpriced spend is charged at the projection, so the budget never reads low.
    const spent = spentBy(reports) ?? estimate;
    out.spentUsd += spent;
    result.spentUsd += spent;
    return { verdict: judgeStage(stage, reports), spent };
  };

  const search = await runStage("search", env.projection.search);
  out.search = search.verdict;
  let note: string;
  if (!search.verdict.pass) {
    out.status = "rejected";
    out.reason = `search: ${search.verdict.reason}`;
    note = `auto: ${out.reason}`;
  } else {
    const estimate = search.spent * env.projection.heldOutPerSearchUsd;
    if (estimate > left()) {
      out.status = "budget";
      out.reason = `passed search (${search.verdict.reason}); held-out needs ~${usd(estimate)}, ${usd(left())} left`;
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

  const verdict = out.status === "rejected" ? "rejected" : null;
  for (const s of saved) {
    deps.record(c.hypothesis, s.report, s.path, {
      verdict,
      note,
      source: "improve",
      improveRun: o.runId,
      improveStage: s.stage,
    });
  }
  return out;
}
