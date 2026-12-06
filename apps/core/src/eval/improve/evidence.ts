// =============================================================================
// Evidence for the `eval improve` proposer: what went wrong, bounded.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.1
//
// Two sources, folded the same way from rollout events:
//
//   eval failures   failing trials of SEARCH-split cases only (the caller
//                   passes those; nothing here knows the split). Per trial:
//                   the scorer's reason, the tail of the calls the agent made,
//                   calls it was refused, loop warnings.
//   real sessions   loop-health warnings (`loop.warned`) and refusals
//                   (`function.denied`) across the user's own sessions, with a
//                   few examples of the calls that led up to each.
//
// The rollout log carries no message bodies, so neither does this. Tool args
// do reach it, so each rendered call is cut to `LIMITS.argChars` and dropped
// whole when it looks like a secret. Model errors are left out on purpose: an
// outage is an environment failure, and §4.3 forbids rules about those.
// =============================================================================

import * as os from "os";
import { containsSecret } from "../../memory/graph/secret-filter.js";
import type { RolloutEvent } from "../../rollout/types.js";
import type { CaseResult, EvalCase } from "../types.js";

export const LIMITS = {
  promptChars: 600,
  argChars: 160,
  callsPerTrial: 12,
  trialsPerCase: 2,
  examplesPerSignal: 3,
  callsPerExample: 8,
};

/**
 * The arg that says what a call did, first match wins; anything else is shown
 * as JSON. `pattern` before `path`: a grep's pattern is the decision, its path
 * mostly the repo root. `read` names it `filePath`.
 */
const PRIMARY_ARGS = ["command", "pattern", "query", "url", "filePath", "file_path", "path", "prompt"];

export interface TrialEvidence {
  reason: string;
  calls: string[];
  denied: string[];
  warnings: string[];
}

export interface CaseEvidence {
  suite: string;
  caseId: string;
  prompt: string;
  passed: number;
  ran: number;
  trials: TrialEvidence[];
  /** Mean model turns per scored trial: what an efficiency win is measured in. */
  meanTurns: number;
}

export interface SignalEvidence {
  /** `warn:<reason>` or `denied:<source>`. */
  signal: string;
  occurrences: number;
  sessions: number;
  /** Per example session: the calls leading up to the first occurrence. */
  examples: string[][];
}

export function describeCall(tool: string, args: Record<string, unknown> = {}): string {
  const key = PRIMARY_ARGS.find((k) => typeof args[k] === "string");
  const raw = key ? String(args[key]) : JSON.stringify(args);
  if (containsSecret(raw)) return `${tool}([redacted])`;
  // The home dir is noise to the proposer and names the user; `~` keeps paths readable.
  const flat = raw.split(os.homedir()).join("~").replace(/\s+/g, " ").trim();
  const cut = flat.length > LIMITS.argChars ? `${flat.slice(0, LIMITS.argChars)}…` : flat;
  return `${tool}(${cut})`;
}

function tail(calls: string[], n: number): string[] {
  // A copy either way: `sessionSignals` keeps appending to `calls`.
  if (calls.length <= n) return [...calls];
  return [`… ${calls.length - n} earlier calls`, ...calls.slice(-n)];
}

export function trialEvidence(reason: string, events: readonly RolloutEvent[]): TrialEvidence {
  const calls: string[] = [];
  const denied: string[] = [];
  const warnings: string[] = [];
  for (const e of events) {
    if (e.type === "function.call") calls.push(describeCall(e.tool, e.args));
    else if (e.type === "function.denied") denied.push(`${describeCall(e.tool, e.args)}: ${e.source}`);
    else if (e.type === "loop.warned") warnings.push(`${e.reason}×${e.count}`);
  }
  return { reason, calls: tail(calls, LIMITS.callsPerTrial), denied, warnings };
}

/**
 * A case with at least one non-infra failure, else null. `load` returns a
 * trial session's rollout events, or null when the log is missing.
 */
export function caseEvidence(
  suite: string,
  kase: EvalCase,
  result: CaseResult,
  load: (sessionId: string) => readonly RolloutEvent[] | null,
): CaseEvidence | null {
  const scored = result.trials.filter((t) => !t.infra);
  const failed = scored.filter((t) => !t.passed);
  if (failed.length === 0) return null;
  return {
    ...caseHead(suite, kase, scored),
    trials: failed.slice(0, LIMITS.trialsPerCase).map((t) =>
      trialEvidence(t.reason, (t.sessionId && load(t.sessionId)) || []),
    ),
  };
}

function caseHead(suite: string, kase: EvalCase, scored: CaseResult["trials"]) {
  const prompt =
    kase.prompt.length > LIMITS.promptChars
      ? `${kase.prompt.slice(0, LIMITS.promptChars)}…`
      : kase.prompt;
  const passed = scored.filter((t) => t.passed).length;
  const meanTurns = scored.length ? scored.reduce((n, t) => n + t.turns, 0) / scored.length : 0;
  return { suite, caseId: kase.id, prompt, passed, ran: scored.length, meanTurns };
}

/**
 * A case that passed every scored trial, with its LONGEST trial's calls: the
 * evidence for an efficiency candidate (§6, "fewer turns"). Null when any
 * trial failed (that is `caseEvidence`'s) or none ran.
 */
export function slowCaseEvidence(
  suite: string,
  kase: EvalCase,
  result: CaseResult,
  load: (sessionId: string) => readonly RolloutEvent[] | null,
): CaseEvidence | null {
  const scored = result.trials.filter((t) => !t.infra);
  if (scored.length === 0 || scored.some((t) => !t.passed)) return null;
  const longest = scored.reduce((a, b) => (b.turns > a.turns ? b : a));
  return {
    ...caseHead(suite, kase, scored),
    trials: [trialEvidence(`passed in ${longest.turns} turns`, (longest.sessionId && load(longest.sessionId)) || [])],
  };
}

export function sessionSignals(
  sessions: ReadonlyArray<{ id: string; events: readonly RolloutEvent[] }>,
): SignalEvidence[] {
  const bySignal = new Map<string, SignalEvidence>();
  for (const { events } of sessions) {
    const calls: string[] = [];
    const seen = new Set<string>();
    for (const e of events) {
      let signal: string | undefined;
      if (e.type === "function.call") calls.push(describeCall(e.tool, e.args));
      else if (e.type === "loop.warned") signal = `warn:${e.reason}`;
      else if (e.type === "function.denied") signal = `denied:${e.source}`;
      if (!signal) continue;
      const s = bySignal.get(signal) ?? { signal, occurrences: 0, sessions: 0, examples: [] };
      bySignal.set(signal, s);
      s.occurrences++;
      if (seen.has(signal)) continue;
      seen.add(signal);
      s.sessions++;
      if (s.examples.length < LIMITS.examplesPerSignal) {
        s.examples.push(tail(calls, LIMITS.callsPerExample));
      }
    }
  }
  return [...bySignal.values()].sort((a, b) => b.sessions - a.sessions);
}
