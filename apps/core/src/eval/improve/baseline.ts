// =============================================================================
// Step 1 of `eval improve`: the shipped prompt on the search split.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §3
//
// Trials go straight through `runTrial`, not `runSuite`: a run of a subset of
// cases must never land in `eval_runs.jsonl`, where `baselineFor` would take
// it as the release gate's baseline. Its results are the proposer's evidence
// and its cost is what the budget projection is built on.
// =============================================================================

import * as fs from "fs";
import { withInfraRetry } from "../ab.js";
import { waitBeforeRetry } from "../ab-run.js";
import { loadSuite } from "../dataset.js";
import { initRunner, runTrial, shutdownRunner } from "../runner.js";
import type { AbReport } from "../ab-run.js";
import type { CaseResult, EvalCase, TrialResult } from "../types.js";

export interface BaselineSuite {
  suite: string;
  cases: EvalCase[];
  results: CaseResult[];
}

export interface BaselineRun {
  suites: BaselineSuite[];
  /** Undefined when any trial was unpriced: a projection needs a real number. */
  costUsd?: number;
  /** Trials re-run after an infrastructure death. */
  retried: number;
}

/**
 * `<runDir>/baseline.json`: what the baseline ran and scored, trial by trial.
 * A trial's `sessionId` is the way back to its transcript, which is what the
 * agentic proposer reads (spec 2026-12-19-agentic-proposer §6 phase 1) and
 * what lets a proposer be re-run on a frozen baseline without paying for
 * the trials again. Cases are stored whole: a suite edited later must not
 * change what a frozen baseline meant.
 */
export const BASELINE_FILE = "baseline.json";
export const BASELINE_VERSION = 1;

export interface BaselineRecord {
  version: typeof BASELINE_VERSION;
  /** The scored model, `provider/model`. */
  model: string;
  trials: number;
  ranAt: string;
  suites: BaselineSuite[];
  costUsd?: number;
  retried: number;
}

export function baselineRecord(run: BaselineRun, model: string, trials: number, ranAt: string): BaselineRecord {
  return { version: BASELINE_VERSION, model, trials, ranAt, ...run };
}

export function loadBaselineRecord(file: string): BaselineRecord {
  const parsed = JSON.parse(fs.readFileSync(file, "utf-8")) as Partial<BaselineRecord>;
  if (parsed.version !== BASELINE_VERSION || !Array.isArray(parsed.suites)) {
    throw new Error(`${file}: not a version ${BASELINE_VERSION} baseline record`);
  }
  return parsed as BaselineRecord;
}

/** Majority-of-N, as `runBaseline` folds a case. */
function caseResult(id: string, runs: TrialResult[]): CaseResult {
  const passed = runs.filter((t) => t.passed).length;
  return { id, trials: runs, passed: passed * 2 > runs.length, consistent: passed === runs.length, quarantined: false };
}

/**
 * A baseline record from the baseline side of saved `eval ab` reports, for
 * replaying a proposer without paying for trials again (spec
 * 2026-12-19-agentic-proposer §6 phase 5). Search cases only, so nothing
 * held-out reaches a proposer. Cases come from the suite as it is now, since
 * an A/B report does not store them; a case edited since is the cost of
 * reusing old trials.
 */
export function baselineFromAb(
  reports: readonly AbReport[],
  loadCases: (suite: string) => EvalCase[],
  isSearch: (suite: string, id: string) => boolean,
): BaselineRecord {
  const suites: BaselineSuite[] = [];
  const models = new Set<string>();
  let cost: number | undefined = 0;
  for (const r of reports) {
    const byId = new Map(loadCases(r.suite).map((c) => [c.id, c]));
    const cases: EvalCase[] = [];
    const results: CaseResult[] = [];
    for (const c of r.cases) {
      const kase = byId.get(c.id);
      const runs = c.trialResults?.baseline;
      if (!kase || !runs?.length || !isSearch(r.suite, c.id)) continue;
      const m = c.resolved?.baseline;
      if (m) models.add(m.model ? `${m.provider}/${m.model}` : m.provider);
      for (const t of runs) cost = cost === undefined || t.costUsd === undefined || t.costPartial ? undefined : cost + t.costUsd;
      cases.push(kase);
      results.push(caseResult(c.id, runs));
    }
    suites.push({ suite: r.suite, cases, results });
  }
  if (models.size > 1) throw new Error(`reports ran different baseline models: ${[...models].join(", ")}`);
  return {
    version: BASELINE_VERSION,
    model: [...models][0] ?? "unknown",
    trials: Math.max(0, ...reports.map((r) => r.trials)),
    ranAt: reports.map((r) => r.ranAt).sort()[0] ?? new Date(0).toISOString(),
    suites,
    costUsd: cost,
    retried: 0,
  };
}

export async function runBaseline(
  split: ReadonlyArray<{ suite: string; ids: readonly string[] }>,
  trials: number,
  model: string,
  retryInfra: number,
  onTrial?: (suite: string, id: string, t: TrialResult) => void,
): Promise<BaselineRun> {
  const config = await initRunner(model);
  const suites: BaselineSuite[] = [];
  let cost: number | undefined = 0;
  let retried = 0;
  try {
    for (const { suite, ids } of split) {
      const wanted = new Set(ids);
      const cases = loadSuite(suite).filter((c) => wanted.has(c.id));
      const results: CaseResult[] = [];
      for (const kase of cases) {
        const runs: TrialResult[] = [];
        for (let i = 0; i < trials; i++) {
          const attempt = await withInfraRetry(() => runTrial(kase, config), retryInfra, waitBeforeRetry);
          const t = attempt.trial;
          retried += attempt.retried;
          runs.push(t);
          onTrial?.(suite, kase.id, t);
          cost = cost === undefined || t.costUsd === undefined || t.costPartial ? undefined : cost + t.costUsd;
        }
        results.push(caseResult(kase.id, runs));
      }
      suites.push({ suite, cases, results });
    }
  } finally {
    await shutdownRunner();
  }
  return { suites, costUsd: cost, retried };
}
