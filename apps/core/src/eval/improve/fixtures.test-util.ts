// Shared builders for the `eval improve` tests. Not a test file itself.

import type { AbCaseResult, AbReport } from "../ab-run.js";
import type { SideTally } from "../ab.js";

export interface SideSpec {
  passed: number;
  ran?: number;
  cost?: number;
  unpriced?: number;
  tokens?: number;
  turns?: number;
}

const tally = (s: SideSpec, trials: number): SideTally => ({
  passed: s.passed,
  ran: s.ran ?? trials,
  turns: s.turns ?? 0,
  repeatedCalls: 0,
  tokens: s.tokens ?? 0,
  costUsd: s.unpriced ? undefined : (s.cost ?? 0.1),
  ...(s.unpriced ? { unpricedTrials: s.unpriced } : {}),
});

export function abCase(id: string, b: SideSpec, c: SideSpec, trials = 3): AbCaseResult {
  const baseline = tally(b, trials);
  const candidate = tally(c, trials);
  return {
    id,
    delta: "unchanged-pass",
    baseline,
    candidate,
    comparable: { pairs: trials, baseline, candidate },
  };
}

export function abReport(suite: string, cases: AbCaseResult[], trials = 3): AbReport {
  return {
    suite,
    ranAt: "2026-12-06T00:00:00.000Z",
    trials,
    sides: { baseline: {}, candidate: {} },
    served: { baseline: [], candidate: [] },
    cases,
  };
}
