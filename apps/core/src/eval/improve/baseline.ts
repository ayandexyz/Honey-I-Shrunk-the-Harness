// =============================================================================
// Step 1 of `eval improve`: the shipped prompt on the search split.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §3
//
// Trials go straight through `runTrial`, not `runSuite`: a run of a subset of
// cases must never land in `eval_runs.jsonl`, where `baselineFor` would take
// it as the release gate's baseline. Its results are the proposer's evidence
// and its cost is what the budget projection is built on.
// =============================================================================

import { withInfraRetry } from "../ab.js";
import { waitBeforeRetry } from "../ab-run.js";
import { loadSuite } from "../dataset.js";
import { initRunner, runTrial, shutdownRunner } from "../runner.js";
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
        const passed = runs.filter((t) => t.passed).length;
        results.push({
          id: kase.id,
          trials: runs,
          passed: passed * 2 > runs.length,
          consistent: passed === runs.length,
          quarantined: false,
        });
      }
      suites.push({ suite, cases, results });
    }
  } finally {
    await shutdownRunner();
  }
  return { suites, costUsd: cost, retried };
}
