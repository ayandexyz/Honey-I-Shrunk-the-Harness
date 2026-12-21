import test from "node:test";
import assert from "node:assert/strict";
import type { EvalCase, TrialResult } from "../types.js";
import { BASELINE_VERSION, type BaselineRecord } from "./baseline.js";
import type { Candidate } from "./candidate.js";
import { compareProposers, renderCompare } from "./compare.js";
import type { ImproveDeps } from "./run.js";
import { splitSide } from "./split.js";

const CASES: EvalCase[] = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, prompt: `prompt ${i}` }) as EvalCase);
const SEARCH = CASES.filter((c) => splitSide("trajectory", c.id) === "search");
const trial = (passed: boolean): TrialResult =>
  ({ passed, reason: passed ? "ok" : "wrong tool", turns: 3, durationMs: 1, inputTokens: 0, outputTokens: 0 }) as TrialResult;

// The first three search cases fail; the rest pass.
const BASELINE: BaselineRecord = {
  version: BASELINE_VERSION,
  model: "minimax/MiniMax-M3",
  trials: 2,
  ranAt: "2026-12-19T00:00:00.000Z",
  retried: 0,
  suites: [
    {
      suite: "trajectory",
      cases: SEARCH,
      results: SEARCH.map((c, i) => {
        const ok = i > 2;
        return { id: c.id, trials: [trial(ok), trial(ok)], passed: ok, consistent: true, quarantined: false };
      }),
    },
  ],
};

const cand = (text: string, ids: number[]): Candidate => ({
  hypothesis: text,
  pattern: "p",
  evidence: ids.map((i) => `case:${SEARCH[i].id}`),
  delta: { op: "add", text },
});

function deps(propose: Record<"digest" | "agent", () => Candidate[] | Error>): { deps: ImproveDeps; files: Map<string, string> } {
  const files = new Map<string, string>();
  const reply = (mode: "digest" | "agent") => async () => {
    const r = propose[mode]();
    if (r instanceof Error) throw r;
    return { candidates: r, errors: [], raw: mode };
  };
  return {
    files,
    deps: {
      loadCases: () => CASES,
      quarantine: () => new Set(),
      mustNotRegress: () => new Set(),
      runBaseline: async () => assert.fail("a comparison never runs trials"),
      realSessions: () => [],
      loadEvents: () => [],
      systemMd: () => "# FreeCode\n",
      ledger: () => [],
      playbookMd: () => "",
      propose: reply("digest"),
      proposeAgent: reply("agent"),
      transcripts: async () => new Map(),
      variantText: () => undefined,
      proposerCost: () => 0.1,
      runAb: async () => assert.fail("a comparison never scores"),
      saveAbReport: () => "",
      record: () => assert.fail("a comparison records nothing in the ledger"),
      writeFile: (f, c) => files.set(f, c),
      log: () => {},
    },
  };
}

const opts = { runDir: "/run", runs: 2, candidates: 3, sinceDays: 90 };

test("the agent wins when it cites more failing cases and passes checks as often", async () => {
  const h = deps({
    digest: () => [cand("Use a tool.", [0, 1])],
    agent: () => [cand("Read first.", [0, 1]), cand("Stop early.", [1, 2])],
  });
  const r = await compareProposers(opts, BASELINE, h.deps);
  assert.equal(r.summaries.digest.meanCited, 2);
  assert.equal(r.summaries.agent.meanCited, 3);
  assert.equal(r.summaries.agent.checkPassRate, 1);
  assert.equal(r.agentWins, true);
  assert.deepEqual(r.attempts.map((a) => `${a.mode}${a.n}`), ["digest1", "agent1", "digest2", "agent2"]);
  assert.ok(h.files.has("/run/compare/agent-2/proposer.txt"));
  assert.match(renderCompare(r, BASELINE, "minimax/MiniMax-M4"), /Phase 5 exit met/);
});

test("citing more is not a win when fewer candidates pass the static checks", async () => {
  const h = deps({
    digest: () => [cand("Use a tool.", [0, 1])],
    // A one-case rule fails §4.3, so half of these would never be scored.
    agent: () => [cand("Read first.", [0, 1, 2]), cand("Stop early.", [2])],
  });
  const r = await compareProposers(opts, BASELINE, h.deps);
  assert.equal(r.summaries.agent.checkPassRate, 0.5);
  assert.equal(r.agentWins, false);
  assert.ok(r.attempts.find((a) => a.mode === "agent")!.notes.some((n) => /a rule for one case/.test(n)));
});

test("a passing case cited as evidence does not count as a case cited", async () => {
  // Indices 3–7 are the five slowest passes (equal turns, stable sort); the last is merely passing.
  const last = SEARCH.length - 1;
  assert.ok(last > 7);
  const h = deps({ digest: () => [cand("Use a tool.", [0, last])], agent: () => [] });
  const r = await compareProposers({ ...opts, runs: 1 }, BASELINE, h.deps);
  assert.deepEqual(r.attempts[0].cited, [`case:${SEARCH[0].id}`]);
});

test("a proposer that throws counts as an attempt that cited nothing, and the run goes on", async () => {
  const h = deps({ digest: () => [cand("Use a tool.", [0, 1])], agent: () => new Error("agent proposer timed out") });
  const r = await compareProposers(opts, BASELINE, h.deps);
  assert.equal(r.attempts.length, 4);
  assert.ok(r.attempts.filter((a) => a.mode === "agent").every((a) => a.failed && a.cited.length === 0));
  assert.equal(r.summaries.agent.meanCited, 0);
  assert.equal(r.agentWins, false);
});
