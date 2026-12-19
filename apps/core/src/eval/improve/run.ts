// =============================================================================
// `eval improve`: baseline → evidence → propose → check → score → record.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §3
//
// Every side effect is a `deps` call, so the whole loop runs in a test with
// a stub `runAb`. Each candidate is scored on its own against the shipped
// prompt; nothing is combined and nothing ships (§7: a person folds a winner
// into system.md).
// =============================================================================

import type { SerializedMessage } from "../../session/store.js";
import type { RolloutEvent } from "../../rollout/types.js";
import type { AbOptions, AbReport } from "../ab-run.js";
import type { ExperimentExtra, ExperimentRecord } from "../experiments.js";
import type { EvalCase } from "../types.js";
import { BASELINE_FILE, baselineRecord, type BaselineRun } from "./baseline.js";
import { Budget } from "./budget.js";
import type { Candidate } from "./candidate.js";
import type { CaseText } from "./checks.js";
import { caseEvidence, sessionSignals, slowCaseEvidence, type CaseEvidence } from "./evidence.js";
import type { ProposeInput, ProposeResult } from "./propose.js";
import { citableFrom, renderEvidence } from "./render.js";
import { redactHeldOut, splitSuite, type SuiteSplit } from "./split.js";
import { scoreCandidate, type CandidateOutcome } from "./score.js";
import { proposeFromWorkdir } from "./workdir/propose.js";
import { settleManifests } from "./manifest.js";

/** Slowest passing search cases shown to the proposer (the efficiency evidence). */
export const SLOW_CASES = 5;

export interface ImproveOptions {
  suites: string[];
  /** The scored model, `provider/model`. */
  model: string;
  candidates: number;
  /** At least one of the two limits (`Budget`). */
  maxUsd?: number;
  maxTrials?: number;
  trials: number;
  /** Re-runs of a trial lost to infrastructure (`withInfraRetry`); each counts against the budget. */
  retryInfra: number;
  sinceDays: number;
  runId: string;
  /** Absolute; variant files for candidates that reach stage 1. */
  variantDir: string;
  /** Absolute; evidence.md, proposer.txt, report.md. */
  runDir: string;
  /**
   * `digest` (v1, the default): one call over evidence.md. `agent`: a
   * read-only agent over a workdir of full transcripts (spec
   * 2026-12-19-agentic-proposer). The default moves once phase 5's
   * comparison says it should.
   */
  proposerMode?: "digest" | "agent";
}

export interface ImproveDeps {
  loadCases(suite: string): EvalCase[];
  quarantine(): Set<string>;
  /** `suite/id` keys from `evals/regression.txt`. */
  mustNotRegress(): Set<string>;
  runBaseline(
    split: Array<{ suite: string; ids: string[] }>,
    trials: number,
    model: string,
    retryInfra: number,
  ): Promise<BaselineRun>;
  realSessions(sinceDays: number): Array<{ id: string; events: RolloutEvent[] }>;
  loadEvents(sessionId: string): RolloutEvent[] | null;
  systemMd(): string;
  ledger(): ExperimentRecord[];
  priorVariants(): string[];
  propose(input: Omit<ProposeInput, "complete">): Promise<ProposeResult>;
  proposeAgent(input: { workdir: string; maxCandidates: number }): Promise<ProposeResult>;
  /** Stored messages per session id; a missing session is simply absent. */
  transcripts(sessionIds: readonly string[]): Promise<Map<string, SerializedMessage[]>>;
  /** The candidate text an experiment ran, while its file still exists. */
  variantText(record: ExperimentRecord): string | undefined;
  /** USD of the proposer call, undefined when unpriced. */
  proposerCost(result: ProposeResult): number | undefined;
  runAb(options: AbOptions): Promise<AbReport>;
  saveAbReport(report: AbReport): string;
  record(hypothesis: string, report: AbReport, reportPath: string, extra: ExperimentExtra): void;
  writeFile(file: string, content: string): void;
  log(line: string): void;
}

export interface ImproveResult {
  options: ImproveOptions;
  splits: SuiteSplit[];
  baselineCostUsd?: number;
  proposerCostUsd?: number;
  /** Failing search cases the proposer was shown. */
  failing: number;
  /** Slow passing search cases the proposer was shown. */
  slow: number;
  proposeErrors: string[];
  outcomes: CandidateOutcome[];
  budget: Budget;
  /** Set when the run ended before scoring every candidate it could. */
  stopped?: string;
}

export async function runImprove(o: ImproveOptions, deps: ImproveDeps): Promise<ImproveResult> {
  const quarantine = deps.quarantine();
  const mustNotRegress = deps.mustNotRegress();
  const cases = new Map(o.suites.map((s) => [s, deps.loadCases(s)]));
  const splits = o.suites.map((s) => splitSuite(s, cases.get(s)!.map((c) => c.id), quarantine, mustNotRegress));
  const budget = new Budget(o.maxUsd, o.maxTrials);
  const result: ImproveResult = { options: o, splits, failing: 0, slow: 0, proposeErrors: [], outcomes: [], budget };
  const stop = (why: string) => ((result.stopped = why), deps.log(`stopped: ${why}`), result);

  const searchCount = splits.reduce((n, s) => n + s.search.length, 0);
  const heldOutCount = splits.reduce((n, s) => n + s.heldOut.length, 0);
  const baselineTrials = searchCount * o.trials;
  const refused = budget.refuse(baselineTrials, o.maxUsd === undefined ? undefined : 0);
  if (refused) return stop(`budget: baseline ${refused}`);

  deps.log(`baseline: ${splits.map((s) => `${s.suite} ${s.search.length}`).join(", ")} search cases × ${o.trials}`);
  const baseline = await deps.runBaseline(
    splits.map((s) => ({ suite: s.suite, ids: s.search })),
    o.trials,
    o.model,
    o.retryInfra,
  );
  result.baselineCostUsd = baseline.costUsd;
  deps.writeFile(
    `${o.runDir}/${BASELINE_FILE}`,
    JSON.stringify(baselineRecord(baseline, o.model, o.trials, new Date().toISOString())),
  );
  budget.charge(baselineTrials + baseline.retried, baseline.costUsd);
  if (baseline.costUsd === undefined && o.maxUsd !== undefined) {
    return stop("baseline cost unknown (unpriced trials): --max-usd cannot be kept; use --max-trials");
  }

  const failing: CaseEvidence[] = [];
  const passing: string[] = [];
  const slow: CaseEvidence[] = [];
  for (const b of baseline.suites) {
    for (const r of b.results) {
      const kase = b.cases.find((c) => c.id === r.id)!;
      const ev = caseEvidence(b.suite, kase, r, deps.loadEvents);
      if (ev) failing.push(ev);
      else passing.push(r.id);
      const s = ev ? null : slowCaseEvidence(b.suite, kase, r, deps.loadEvents);
      if (s) slow.push(s);
    }
  }
  slow.sort((a, b) => b.meanTurns - a.meanTurns).splice(SLOW_CASES);
  result.failing = failing.length;
  result.slow = slow.length;

  // With every case passing, a candidate can still win on turns (§6), so
  // the run only stops when there is nothing at all to propose from.
  const sessions = deps.realSessions(o.sinceDays);
  const signals = sessionSignals(sessions);
  if (failing.length === 0 && slow.length === 0 && signals.length === 0) {
    return stop("no failing or slow case and no session signal: nothing to propose from");
  }
  const input = { failing, passing, slow, signals, sessionCount: sessions.length, sinceDays: o.sinceDays };
  const evidenceMd = renderEvidence(input);
  deps.writeFile(`${o.runDir}/evidence.md`, evidenceMd);

  const systemMd = deps.systemMd();
  const heldOut = new Set(splits.flatMap((s) => s.heldOut));
  const ledger = deps.ledger().map((r) => ({
    ...r,
    hypothesis: redactHeldOut(r.hypothesis, heldOut),
    ...(r.note === undefined ? {} : { note: redactHeldOut(r.note, heldOut) }),
  }));
  const proposed =
    o.proposerMode === "agent"
      ? await proposeFromWorkdir(o, deps, baseline, splits, ledger, systemMd)
      : await deps.propose({ systemMd, evidenceMd, ledger, maxCandidates: o.candidates });
  deps.writeFile(`${o.runDir}/proposer.txt`, proposed.raw);
  const searchIds = new Set(splits.flatMap((s) => s.search));
  result.proposeErrors = [...proposed.errors, ...settleManifests(proposed.candidates, searchIds, proposed.read)];
  result.proposerCostUsd = deps.proposerCost(proposed);
  budget.charge(0, result.proposerCostUsd);
  if (result.proposerCostUsd === undefined && o.maxUsd !== undefined) {
    return stop("proposer cost unknown (unpriced model): --max-usd cannot be kept");
  }

  const allCases: CaseText[] = [...cases.values()].flat().map((c) => ({
    id: c.id,
    texts: [c.prompt, ...(c.followUps ?? []), ...(c.sessions ?? []), ...(c.sessionFollowUps ?? []).flat()],
    files: Object.keys(c.files ?? {}),
  }));
  const ctx = { cases: allCases, citable: citableFrom(input), systemMd, priorVariants: deps.priorVariants() };
  const projection = {
    searchUsd: baseline.costUsd === undefined ? undefined : 2 * baseline.costUsd,
    searchTrials: 2 * baselineTrials,
    heldOutTrials: 2 * heldOutCount * o.trials,
    heldOutPerSearch: heldOutCount / Math.max(1, searchCount),
  };

  for (const [i, candidate] of proposed.candidates.entries()) {
    const outcome = await scoreCandidate(candidate as Candidate, i + 1, { o, deps, ctx, splits, projection, result });
    result.outcomes.push(outcome);
    deps.log(`#${i + 1} ${outcome.status}${outcome.reason ? `: ${outcome.reason}` : ""}`);
    if (outcome.status === "budget") return stop(`budget: ${outcome.reason}`);
  }
  return result;
}
