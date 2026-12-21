// =============================================================================
// `eval improve --compare-proposers <runDir>`: both proposers, N times each,
// on one frozen baseline.json. No trials: proposer calls are the only cost.
// Spec: docs/specs/2026-12-19-agentic-proposer.md §6 phase 5, §7
//
// Measured per attempt: distinct failing or slow cases the candidates cite
// (the evidence they reasoned from) and how many pass the §4.4 static checks
// (how many would be worth scoring). Scoring them is phase 6's job.
// =============================================================================

import type { BaselineRecord } from "./baseline.js";
import { checkCandidate } from "./checks.js";
import { checkContextFor, gatherEvidence, promptFiles, proposeCandidates } from "./prepare.js";
import { renderEvidence } from "./render.js";
import type { ImproveDeps } from "./run.js";
import { splitSuite } from "./split.js";

export type ProposerMode = "digest" | "agent";
export const MODES: readonly ProposerMode[] = ["digest", "agent"];

export interface CompareOptions {
  /** Holds baseline.json; attempts are written under `<runDir>/compare/`. */
  runDir: string;
  runs: number;
  candidates: number;
  sinceDays: number;
}

export interface Attempt {
  mode: ProposerMode;
  n: number;
  candidates: number;
  passedChecks: number;
  /** Distinct `case:<id>` labels of failing or slow cases cited by any candidate. */
  cited: string[];
  /** Parse and manifest notes, check failures, or the proposer's own error. */
  notes: string[];
  costUsd?: number;
  durationMs: number;
  failed?: boolean;
}

export interface ModeSummary {
  mode: ProposerMode;
  attempts: number;
  meanCited: number;
  /** Over every attempt's candidates; undefined with none proposed. */
  checkPassRate?: number;
  candidates: number;
  /** Undefined when any attempt was unpriced. */
  costUsd?: number;
}

export interface CompareResult {
  attempts: Attempt[];
  summaries: Record<ProposerMode, ModeSummary>;
  /** Failing + slow cases the proposers were shown. */
  shown: number;
  /** §7 phase 5: more distinct cases cited, and checks passed at least as often. */
  agentWins: boolean;
}

export async function compareProposers(
  o: CompareOptions,
  baseline: BaselineRecord,
  deps: ImproveDeps,
): Promise<CompareResult> {
  const quarantine = deps.quarantine();
  const mustNotRegress = deps.mustNotRegress();
  const suites = baseline.suites.map((s) => s.suite);
  const cases = new Map(suites.map((s) => [s, deps.loadCases(s)]));
  const splits = suites.map((s) => splitSuite(s, cases.get(s)!.map((c) => c.id), quarantine, mustNotRegress));

  const input = gatherEvidence(baseline, deps, o.sinceDays);
  const evidenceMd = renderEvidence(input);
  const prompt = promptFiles(deps);
  const ctx = checkContextFor(cases.values(), input, prompt, deps);
  deps.writeFile(`${o.runDir}/compare/evidence.md`, evidenceMd);

  const attempts: Attempt[] = [];
  // Interleaved, so a provider slowdown or outage halfway through hits both.
  for (let n = 1; n <= o.runs; n++) {
    for (const mode of MODES) {
      const dir = `${o.runDir}/compare/${mode}-${n}`;
      const started = Date.now();
      try {
        const proposed = await proposeCandidates(
          { model: baseline.model, trials: baseline.trials, runDir: dir, candidates: o.candidates, proposerMode: mode },
          deps,
          baseline,
          splits,
          evidenceMd,
          prompt,
        );
        deps.writeFile(`${dir}/proposer.txt`, proposed.raw);
        const notes = [...proposed.errors];
        let passedChecks = 0;
        const cited = new Set<string>();
        for (const [i, c] of proposed.candidates.entries()) {
          const check = checkCandidate(c, ctx);
          if (check.ok) passedChecks++;
          else notes.push(`#${i + 1}: ${check.reason}`);
          for (const e of c.evidence) {
            const kind = ctx.citable.get(e);
            if (kind === "failing" || kind === "slow") cited.add(e);
          }
        }
        attempts.push({
          mode,
          n,
          candidates: proposed.candidates.length,
          passedChecks,
          cited: [...cited].sort(),
          notes,
          costUsd: deps.proposerCost(proposed),
          durationMs: Date.now() - started,
        });
      } catch (err) {
        attempts.push({
          mode, n, candidates: 0, passedChecks: 0, cited: [], notes: [(err as Error).message],
          durationMs: Date.now() - started, failed: true,
        });
      }
      const a = attempts[attempts.length - 1];
      deps.log(`${mode} ${n}/${o.runs}: ${a.passedChecks}/${a.candidates} pass checks, ${a.cited.length} cases cited`);
    }
  }

  const summaries = Object.fromEntries(MODES.map((m) => [m, summarise(m, attempts)])) as Record<ProposerMode, ModeSummary>;
  const { digest, agent } = summaries;
  const agentWins =
    agent.meanCited > digest.meanCited && (agent.checkPassRate ?? 0) >= (digest.checkPassRate ?? 0);
  return { attempts, summaries, shown: input.failing.length + input.slow.length, agentWins };
}

function summarise(mode: ProposerMode, all: readonly Attempt[]): ModeSummary {
  const mine = all.filter((a) => a.mode === mode);
  const candidates = mine.reduce((n, a) => n + a.candidates, 0);
  const passed = mine.reduce((n, a) => n + a.passedChecks, 0);
  return {
    mode,
    attempts: mine.length,
    // A failed attempt counts as citing nothing: a proposer that errors out is worse, not absent.
    meanCited: mine.length ? mine.reduce((n, a) => n + a.cited.length, 0) / mine.length : 0,
    checkPassRate: candidates ? passed / candidates : undefined,
    candidates,
    costUsd: mine.reduce<number | undefined>(
      (s, a) => (s === undefined || a.costUsd === undefined ? undefined : s + a.costUsd),
      0,
    ),
  };
}

const pct = (r: number | undefined) => (r === undefined ? "—" : `${Math.round(r * 100)}%`);
const usd = (v: number | undefined) => (v === undefined ? "unpriced" : `$${v.toFixed(2)}`);

export function renderCompare(r: CompareResult, baseline: BaselineRecord, proposer: string): string {
  const lines = [
    "# Proposer comparison",
    "",
    `Baseline: ${baseline.model}, ${baseline.trials} trials, ran ${baseline.ranAt}. ` +
      `Proposer: ${proposer}. ${r.shown} failing or slow case(s) shown.`,
    "",
    "| mode | attempts | mean cases cited | pass checks | cost |",
    "|---|---|---|---|---|",
    ...MODES.map((m) => {
      const s = r.summaries[m];
      return `| ${m} | ${s.attempts} | ${s.meanCited.toFixed(1)} | ${pct(s.checkPassRate)} of ${s.candidates} | ${usd(s.costUsd)} |`;
    }),
    "",
    r.agentWins
      ? "**Phase 5 exit met:** the agent cites more distinct cases and passes checks at least as often."
      : "**Phase 5 exit not met:** the agent must cite more distinct cases and pass checks at least as often.",
    "",
    "## Attempts",
  ];
  for (const a of r.attempts) {
    lines.push(
      "",
      `### ${a.mode} ${a.n}${a.failed ? " — failed" : ""}`,
      "",
      `${a.passedChecks}/${a.candidates} pass checks, ${Math.round(a.durationMs / 1000)}s, ${usd(a.costUsd)}. ` +
        `Cited: ${a.cited.join(", ") || "none"}.`,
      ...a.notes.map((x) => `- ${x}`),
    );
  }
  return lines.join("\n") + "\n";
}
