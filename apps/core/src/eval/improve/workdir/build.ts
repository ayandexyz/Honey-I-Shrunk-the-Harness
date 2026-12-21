// =============================================================================
// The agentic proposer's workdir: files it reads as it chooses, instead of
// v1's one digest. Spec: docs/specs/2026-12-19-agentic-proposer.md §3
//
// Pure: everything it needs is passed in, the result is a path → content map
// the caller writes. That is what lets the held-out guarantee be a test.
//
// Held-out stays held out four ways: the baseline only ever ran search cases;
// any baseline case `isSearch` rejects anyway is dropped; a prior
// experiment's per-case rows are filtered the same way (hand-run `eval ab`
// entries cover whole suites, held-out cases included); and every file gets a
// last `redactHeldOut` pass, since hand-written ledger notes name cases.
// =============================================================================

import type { SerializedMessage } from "../../../session/store.js";
import type { ExperimentRecord } from "../../experiments.js";
import type { CaseResult, EvalCase, TrialResult } from "../../types.js";
import type { BaselineRecord } from "../baseline.js";
import { playbookForProposer } from "../propose-prompt.js";
import { redactHeldOut } from "../split.js";
import { renderReadme } from "./readme.js";
import { cutMiddle, renderTranscript, scrub, type RenderOptions } from "./transcript.js";

export const WORKDIR_LIMITS = {
  /** Passing cases shown for their longest trial (v1's `SLOW_CASES`). */
  slowCases: 5,
  /** Most recent decided experiments given a `prior/` file. */
  priorEntries: 20,
  fixtureChars: 4000,
  /** Trial files stop being added past this; README lists what was left out. */
  maxBytes: 1_500_000,
};

export interface WorkdirInput extends RenderOptions {
  baseline: BaselineRecord;
  /** A session's stored messages, or null when it is gone. */
  messages(sessionId: string): SerializedMessage[] | null;
  systemMd: string;
  /** The shipped playbook: the rules a candidate may change, with their ids. */
  playbookMd: string;
  /** The proposer's rules and reply format (`PROPOSER_SYSTEM`). */
  rules: string;
  ledgerMd: string;
  ledger: readonly ExperimentRecord[];
  /** The candidate text an experiment appended or swapped in, when its file still exists. */
  variantText(record: ExperimentRecord): string | undefined;
  isSearch(suite: string, caseId: string): boolean;
  /** Every held-out case id, redacted from every file as a last pass. */
  heldOut: ReadonlySet<string>;
}

export interface CaseIndexRow {
  path: string;
  kind: "failing" | "slow";
  passed: number;
  ran: number;
  meanTurns: number;
}

export interface Workdir {
  files: Map<string, string>;
  index: CaseIndexRow[];
  /** Trial files left out by `maxBytes`. */
  cut: string[];
}

const scored = (r: CaseResult) => r.trials.filter((t) => !t.infra);
const mean = (ts: readonly TrialResult[]) => (ts.length ? ts.reduce((n, t) => n + t.turns, 0) / ts.length : 0);

function caseMd(suite: string, kase: EvalCase, result: CaseResult, o: RenderOptions): string {
  const ts = scored(result);
  // The suite's own bookkeeping says why a case exists, not what the agent faced.
  const { id, prompt, files, failureCategory: _f, whyModelBacked: _w, knownGap: _k, ...checks } = kase;
  const fixtures = Object.entries(files ?? {}).map(
    ([name, body]) => `### ${name}\n\n\`\`\`\n${cutMiddle(body, WORKDIR_LIMITS.fixtureChars)}\n\`\`\``,
  );
  return scrub(
    [
      `# ${suite}/${id}`,
      `Passed ${ts.filter((t) => t.passed).length}/${ts.length}, mean ${mean(ts).toFixed(1)} turns.`,
      `## Prompt\n\n${prompt}`,
      `## What it checks\n\n\`\`\`json\n${JSON.stringify(checks, null, 2)}\n\`\`\``,
      ...(fixtures.length ? ["## Fixture files", ...fixtures] : []),
      "## Trials",
      ...result.trials.map((t, i) => `- trial-${i + 1}: ${t.infra ? "lost to infrastructure" : t.passed ? "passed" : "failed"}, ${t.turns} turns — ${t.reason}`),
    ].join("\n\n"),
    o,
  );
}

function trialMd(t: TrialResult, n: number, input: WorkdirInput): string | null {
  const sessions = [...(t.earlierSessionIds ?? []), ...(t.sessionId ? [t.sessionId] : [])];
  const parts = sessions.map((id, i) => {
    const msgs = input.messages(id);
    const head = sessions.length > 1 ? `## Session ${i + 1} of ${sessions.length}\n\n` : "";
    return `${head}${msgs ? renderTranscript(msgs, input) : "(transcript not found)"}`;
  });
  if (!parts.length) return null;
  const verdict = t.passed ? "passed" : "failed";
  return [`# Trial ${n}: ${verdict} in ${t.turns} turns`, scrub(`Scorer: ${t.reason}`, input), ...parts].join("\n\n");
}

/** Which trials of a case are worth a file: every failure plus one pass, or a slow case's longest. */
function pickTrials(result: CaseResult, kind: CaseIndexRow["kind"]): number[] {
  const ts = result.trials.map((t, i) => ({ t, i })).filter(({ t }) => !t.infra);
  if (kind === "slow") return [ts.reduce((a, b) => (b.t.turns > a.t.turns ? b : a)).i];
  const contrast = ts.find(({ t }) => t.passed);
  return [...ts.filter(({ t }) => !t.passed).map(({ i }) => i), ...(contrast ? [contrast.i] : [])];
}

function priorMd(r: ExperimentRecord, input: WorkdirInput): string {
  const rows = (r.cases ?? [])
    .filter((c) => input.isSearch(r.suite, c.id))
    .map((c) => `| ${c.id} | ${c.baseline.passed}/${c.baseline.ran} → ${c.candidate.passed}/${c.candidate.ran} | ${c.baseline.turns} → ${c.candidate.turns} |`);
  const text = input.variantText(r);
  return scrub(
    [
      `# ${r.id}: ${r.verdict}`,
      `Hypothesis: ${r.hypothesis}`,
      ...(r.note ? [`Note: ${r.note}`] : []),
      ...(text ? [`## Text tried\n\n${text}`] : []),
      ...(rows.length ? ["## Search-split cases (passes, turns)", "| case | passes | turns |\n|---|---|---|", rows.join("\n")] : []),
    ].join("\n\n"),
    input,
  );
}

export function buildWorkdir(input: WorkdirInput): Workdir {
  const files = new Map<string, string>([
    ["system.md", input.systemMd],
    ["playbook.md", playbookForProposer(input.playbookMd, input.ledger)],
    ["ledger.md", input.ledgerMd],
  ]);
  const index: CaseIndexRow[] = [];
  const trialFiles: Array<[string, string]> = [];

  const rows = input.baseline.suites.flatMap((s) =>
    s.results
      .filter((r) => input.isSearch(s.suite, r.id) && scored(r).length > 0)
      .map((r) => ({ suite: s.suite, result: r, kase: s.cases.find((c) => c.id === r.id)! })),
  );
  const failing = rows.filter((x) => scored(x.result).some((t) => !t.passed));
  const slow = rows
    .filter((x) => !failing.includes(x))
    .sort((a, b) => mean(scored(b.result)) - mean(scored(a.result)))
    .slice(0, WORKDIR_LIMITS.slowCases);

  for (const [kind, group] of [["failing", failing], ["slow", slow]] as const) {
    for (const { suite, result, kase } of group) {
      const dir = `cases/${suite}/${kase.id}`;
      const ts = scored(result);
      files.set(`${dir}/case.md`, caseMd(suite, kase, result, input));
      index.push({ path: dir, kind, passed: ts.filter((t) => t.passed).length, ran: ts.length, meanTurns: mean(ts) });
      for (const i of pickTrials(result, kind)) {
        const md = trialMd(result.trials[i], i + 1, input);
        if (md) trialFiles.push([`${dir}/trial-${i + 1}.md`, md]);
      }
    }
  }

  const decided = input.ledger.filter((r) => r.verdict !== null).slice(-WORKDIR_LIMITS.priorEntries);
  for (const r of decided) files.set(`prior/${r.id}.md`, priorMd(r, input));

  let bytes = [...files.values()].reduce((n, s) => n + s.length, 0);
  const cut: string[] = [];
  for (const [path, md] of trialFiles) {
    if (bytes + md.length > WORKDIR_LIMITS.maxBytes) cut.push(path);
    else (files.set(path, md), (bytes += md.length));
  }
  files.set("README.md", renderReadme({ rules: input.rules, index, cut, prior: decided.length }));
  for (const [path, content] of files) files.set(path, redactHeldOut(content, input.heldOut));
  return { files, index, cut };
}
