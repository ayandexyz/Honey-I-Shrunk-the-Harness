// =============================================================================
// `eval improve` between the baseline and scoring: evidence, proposal, and
// the static-check context. Shared by `runImprove` and `compareProposers`, so
// a proposer compared on a frozen baseline sees exactly what a live run's does.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §3–4
// =============================================================================

import type { ExperimentRecord } from "../experiments.js";
import type { EvalCase } from "../types.js";
import type { BaselineRun } from "./baseline.js";
import type { CaseText, CheckContext } from "./checks.js";
import { caseEvidence, sessionSignals, slowCaseEvidence, type CaseEvidence } from "./evidence.js";
import { settleManifests } from "./manifest.js";
import type { ProposeResult } from "./propose.js";
import { citableFrom, type EvidenceInput } from "./render.js";
import type { ImproveDeps, ImproveOptions } from "./run.js";
import { redactHeldOut, type SuiteSplit } from "./split.js";
import { proposeFromWorkdir } from "./workdir/propose.js";

/** Slowest passing search cases shown to the proposer (the efficiency evidence). */
export const SLOW_CASES = 5;

export function gatherEvidence(baseline: BaselineRun, deps: ImproveDeps, sinceDays: number): EvidenceInput {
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
  const sessions = deps.realSessions(sinceDays);
  return { failing, passing, slow, signals: sessionSignals(sessions), sessionCount: sessions.length, sinceDays };
}

/** The ledger with every held-out id replaced, before any proposer sees it. */
export function redactedLedger(deps: ImproveDeps, splits: readonly SuiteSplit[]): ExperimentRecord[] {
  const heldOut = new Set(splits.flatMap((s) => s.heldOut));
  return deps.ledger().map((r) => ({
    ...r,
    hypothesis: redactHeldOut(r.hypothesis, heldOut),
    ...(r.note === undefined ? {} : { note: redactHeldOut(r.note, heldOut) }),
  }));
}

export type ProposeOptions = Pick<ImproveOptions, "model" | "trials" | "runDir" | "candidates" | "proposerMode">;

/** What the proposer reads of the prompt: system.md as context, the playbook it changes. */
export interface PromptFiles {
  systemMd: string;
  playbookMd: string;
}

export function promptFiles(deps: ImproveDeps): PromptFiles {
  return { systemMd: deps.systemMd(), playbookMd: deps.playbookMd() };
}

/** Propose with the chosen mode; `errors` includes the manifest notes. */
export async function proposeCandidates(
  o: ProposeOptions,
  deps: ImproveDeps,
  baseline: BaselineRun,
  splits: readonly SuiteSplit[],
  evidenceMd: string,
  prompt: PromptFiles,
): Promise<ProposeResult> {
  const ledger = redactedLedger(deps, splits);
  const proposed =
    o.proposerMode === "agent"
      ? await proposeFromWorkdir(o, deps, baseline, splits, ledger, prompt)
      : await deps.propose({ ...prompt, evidenceMd, ledger, maxCandidates: o.candidates });
  const searchIds = new Set(splits.flatMap((s) => s.search));
  return { ...proposed, errors: [...proposed.errors, ...settleManifests(proposed.candidates, searchIds, proposed.read)] };
}

export function checkContextFor(
  cases: Iterable<EvalCase[]>,
  input: EvidenceInput,
  prompt: PromptFiles,
  deps: ImproveDeps,
): CheckContext {
  const all: CaseText[] = [...cases].flat().map((c) => ({
    id: c.id,
    texts: [c.prompt, ...(c.followUps ?? []), ...(c.sessions ?? []), ...(c.sessionFollowUps ?? []).flat()],
    files: Object.keys(c.files ?? {}),
  }));
  const priorDeltas = deps.ledger().flatMap((r) => (r.playbookDelta ? [r.playbookDelta] : []));
  return { cases: all, citable: citableFrom(input), playbookMd: prompt.playbookMd, priorDeltas };
}
