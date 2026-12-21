import test from "node:test";
import assert from "node:assert/strict";
import type { AbOptions, AbReport } from "../ab-run.js";
import type { ExperimentExtra } from "../experiments.js";
import type { CaseResult, EvalCase, TrialResult } from "../types.js";
import type { Candidate } from "./candidate.js";
import { BASELINE_VERSION, type BaselineRecord } from "./baseline.js";
import { abCase, abReport } from "./fixtures.test-util.js";
import { renderReport } from "./report.js";
import { runImprove, type ImproveDeps, type ImproveOptions } from "./run.js";
import { splitSide } from "./split.js";

// 30 cases so both splits are non-empty; ids are generic so no candidate text quotes one.
const CASES: EvalCase[] = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, prompt: `prompt ${i}` }) as EvalCase);
const SEARCH = CASES.filter((c) => splitSide("trajectory", c.id) === "search").map((c) => c.id);
const HELD_OUT = CASES.filter((c) => splitSide("trajectory", c.id) === "heldOut").map((c) => c.id);
const SYSTEM = "# FreeCode\n\n## Tools\n\nUse tools.\n";

const trial = (passed: boolean, cost = 0.01, turns = 3): TrialResult => ({
  passed,
  reason: passed ? "ok" : "wrong tool",
  turns,
  durationMs: 1,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: cost,
});

const candidate = (text: string, evidence = [`case:${SEARCH[0]}`, `case:${SEARCH[1]}`]): Candidate => ({
  hypothesis: `h: ${text}`,
  pattern: "p",
  evidence,
  delta: { op: "add", text },
});
/** The shipped playbook in these tests: the header comment, no rules yet. */
const PLAYBOOK = "<!-- learned rules -->\n";

interface Harness {
  deps: ImproveDeps;
  abCalls: AbOptions[];
  records: Array<{ hypothesis: string; extra: ExperimentExtra }>;
  files: Map<string, string>;
}

function harness(over: {
  candidates?: Candidate[];
  baselineCost?: number;
  allPass?: boolean;
  ab?: (o: AbOptions) => AbReport;
  proposerCost?: number;
}): Harness {
  const h: Harness = { abCalls: [], records: [], files: new Map(), deps: undefined as unknown as ImproveDeps };
  h.deps = {
    loadCases: () => CASES,
    quarantine: () => new Set(),
    mustNotRegress: () => new Set(),
    runBaseline: async (split) => ({
      retried: 0,
      costUsd: "baselineCost" in over ? over.baselineCost : 1,
      suites: split.map(({ suite, ids }) => ({
        suite,
        cases: CASES.filter((c) => ids.includes(c.id)),
        // The first two search cases fail unless everything passes.
        results: ids.map((id, i): CaseResult => {
          const ok = over.allPass || i > 1;
          return { id, trials: [trial(ok), trial(ok), trial(ok)], passed: ok, consistent: ok, quarantined: false };
        }),
      })),
    }),
    realSessions: () => [],
    loadEvents: () => [],
    systemMd: () => SYSTEM,
    ledger: () => [],
    playbookMd: () => PLAYBOOK,
    propose: async () => ({ candidates: over.candidates ?? [], errors: [], raw: "{}" }),
    proposeAgent: async () => ({ candidates: over.candidates ?? [], errors: [], raw: "{}" }),
    transcripts: async () => new Map(),
    variantText: () => undefined,
    proposerCost: () => ("proposerCost" in over ? over.proposerCost : 0.2),
    runAb: async (o) => {
      h.abCalls.push(o);
      return (over.ab ?? (() => abReport(o.suite, o.only.map((id) => abCase(id, { passed: 3 }, { passed: 3 })))))(o);
    },
    saveAbReport: () => `/ab/${h.abCalls.length}.json`,
    record: (hypothesis, _r, _p, extra) => h.records.push({ hypothesis, extra }),
    writeFile: (file, content) => h.files.set(file, content),
    log: () => {},
  };
  return h;
}

const opts = (over: Partial<ImproveOptions> = {}): ImproveOptions => ({
  suites: ["trajectory"],
  model: "anthropic/claude-haiku-5-5",
  candidates: 4,
  maxUsd: 20,
  trials: 3,
  retryInfra: 1,
  sinceDays: 90,
  runId: "run1",
  variantDir: "/variants",
  runDir: "/run",
  ...over,
});

/** Search: the first two search cases go 0/3 → 3/3. Held-out: unchanged, or as given. */
const winning = (heldOut: (id: string) => ReturnType<typeof abCase>) => (o: AbOptions) =>
  abReport(
    o.suite,
    o.only.map((id) =>
      HELD_OUT.includes(id)
        ? heldOut(id)
        : abCase(id, { passed: SEARCH.indexOf(id) < 2 ? 0 : 3 }, { passed: 3 }),
    ),
  );

test("with --max-usd, stops before proposing when the baseline cost is unknown", async () => {
  const h = harness({ baselineCost: undefined, candidates: [candidate("a")] });
  const r = await runImprove(opts(), h.deps);
  assert.match(r.stopped ?? "", /baseline cost unknown/);
  assert.equal(h.abCalls.length, 0);
});

test("with every case passing, the proposer still gets the slowest cases to work from", async () => {
  const h = harness({ allPass: true });
  const r = await runImprove(opts(), h.deps);
  assert.equal(r.stopped, undefined);
  assert.equal(r.failing, 0);
  assert.equal(r.slow, 5);
  assert.match(h.files.get("/run/evidence.md") ?? "", /Passing but slow .*\(5\)/);
});

test("a candidate that keeps every pass and cuts turns by 10% wins on turns", async () => {
  const h = harness({
    candidates: [candidate("Stop once the answer is in hand.")],
    ab: (o) => abReport(o.suite, o.only.map((id) => abCase(id, { passed: 3, turns: 30 }, { passed: 3, turns: 25 }))),
  });
  const r = await runImprove(opts(), h.deps);
  assert.equal(r.outcomes[0].status, "survived", r.outcomes[0].reason);
  assert.equal(r.outcomes[0].search?.win, "turns");
  assert.match(r.outcomes[0].search?.reason ?? "", /turns −17%/);
});

test("held-out rejects a candidate that adds more than 10% turns", async () => {
  const h = harness({
    candidates: [candidate("Stop once the answer is in hand.")],
    ab: (o) =>
      abReport(
        o.suite,
        o.only.map((id) =>
          HELD_OUT.includes(id)
            ? abCase(id, { passed: 3, turns: 10 }, { passed: 3, turns: 12 })
            : abCase(id, { passed: 3, turns: 30 }, { passed: 3, turns: 25 }),
        ),
      ),
  });
  const r = await runImprove(opts(), h.deps);
  assert.equal(r.outcomes[0].status, "rejected");
  assert.match(r.outcomes[0].reason ?? "", /held-out turns \+20%/);
});

test("stops when the proposer is unpriced", async () => {
  const r = await runImprove(opts(), harness({ proposerCost: undefined, candidates: [candidate("a")] }).deps);
  assert.match(r.stopped ?? "", /proposer cost unknown/);
});

test("a candidate that fails a static check costs nothing and is not recorded", async () => {
  const h = harness({ candidates: [candidate("Use a tool.", [`case:${SEARCH[0]}`])] });
  const r = await runImprove(opts(), h.deps);
  assert.equal(r.outcomes[0].status, "dropped");
  assert.equal(h.abCalls.length, 0);
  assert.equal(h.records.length, 0);
});

test("search runs only search cases, with the variant on the candidate side alone", async () => {
  const h = harness({ candidates: [candidate("Read before editing.")] });
  const r = await runImprove(opts(), h.deps);
  assert.equal(r.outcomes[0].status, "rejected");
  assert.deepEqual(h.abCalls[0].only, SEARCH);
  assert.equal(h.abCalls[0].baseline.env.FREECODE_PLAYBOOK_FILE, undefined);
  assert.ok("FREECODE_PLAYBOOK_FILE" in h.abCalls[0].baseline.env, "baseline explicitly runs the shipped playbook");
  assert.equal(h.abCalls[0].candidate.env.FREECODE_PLAYBOOK_FILE, "/variants/run1-1.md");
  assert.equal(h.abCalls[0].candidate.env.FREECODE_APPEND_SYSTEM_FILE, undefined, "system.md is never the variant now");
  assert.equal(h.files.get("/variants/run1-1.md"), `${PLAYBOOK}- [pb-0001] Read before editing.\n`);
  assert.deepEqual(h.records[0].extra.playbookDelta, { op: "add", id: "pb-0001", text: "Read before editing." });
  assert.match(renderReport(r), /## Playbook rules\n\n\(no rules yet\)/, "an empty playbook says so in the report");
  assert.equal(h.abCalls.length, 1, "held-out never runs after a search failure");
  assert.deepEqual(h.records.map((x) => [x.extra.verdict, x.extra.improveStage]), [["rejected", "search"]]);
  assert.match(h.records[0].extra.note ?? "", /^auto: search: net passes \+0/);
});

test("a candidate that wins search and holds held-out survives, with null verdicts", async () => {
  const h = harness({ candidates: [candidate("Read before editing.")], ab: winning((id) => abCase(id, { passed: 3 }, { passed: 3 })) });
  const r = await runImprove(opts(), h.deps);
  assert.equal(r.outcomes[0].status, "survived", r.outcomes[0].reason);
  assert.deepEqual(h.abCalls[1].only, HELD_OUT);
  assert.deepEqual(h.records.map((x) => [x.extra.verdict, x.extra.improveStage, x.extra.source]), [
    [null, "search", "improve"],
    [null, "heldOut", "improve"],
  ]);
  assert.match(h.records[0].extra.note ?? "", /confirm on the daily model/);
  assert.match(renderReport(r), /## Needs you\n\n- #1 survived both stages/);
});

test("a held-out regression rejects, and its note names no held-out case", async () => {
  const h = harness({
    candidates: [candidate("Read before editing.")],
    ab: winning((id) => abCase(id, { passed: 3 }, { passed: id === HELD_OUT[0] ? 0 : 3 })),
  });
  const r = await runImprove(opts(), h.deps);
  assert.equal(r.outcomes[0].status, "rejected");
  for (const rec of h.records) {
    assert.equal(rec.extra.verdict, "rejected");
    assert.doesNotMatch(rec.extra.note ?? "", new RegExp(`\\b${HELD_OUT[0]}\\b`));
  }
  assert.match(renderReport(r), /Nothing: no candidate survived/);
});

test("the budget stops a stage it cannot cover, and the run with it", async () => {
  // Baseline $1 + proposer $0.2 spent, a search stage projects to $2: $3.30
  // admits the first, whose real spend ($0.20 a case) leaves nothing for the second.
  const h = harness({ candidates: [candidate("Read before editing."), candidate("Batch reads.")] });
  const r = await runImprove(opts({ maxUsd: 3.3 }), h.deps);
  assert.equal(r.outcomes[0].status, "rejected", "first candidate fits");
  assert.equal(r.outcomes.length, 2);
  assert.equal(r.outcomes[1].status, "budget");
  assert.match(r.stopped ?? "", /budget/);
  assert.equal(h.abCalls.length, 1);
});

test("passing search but out of budget for held-out leaves the verdict to a person", async () => {
  // Search costs $0.20 a case (both sides); held-out is projected from that by
  // case count. Leave one cent less than the projection.
  const h = harness({ candidates: [candidate("Read before editing.")], ab: winning((id) => abCase(id, { passed: 3 }, { passed: 3 })) });
  const searchCost = SEARCH.length * 0.2;
  const heldOutEstimate = searchCost * (HELD_OUT.length / SEARCH.length);
  const r = await runImprove(opts({ maxUsd: 1.2 + searchCost + heldOutEstimate - 0.01 }), h.deps);
  assert.equal(r.outcomes[0].status, "budget");
  assert.match(r.outcomes[0].reason ?? "", /passed search/);
  assert.deepEqual(h.records.map((x) => x.extra.verdict), [null]);
  assert.match(renderReport(r), /#1 passed search, held-out not run/);
});

test("evidence and the proposer's raw reply are written to the run dir", async () => {
  const h = harness({ candidates: [] });
  await runImprove(opts(), h.deps);
  assert.match(h.files.get("/run/evidence.md") ?? "", new RegExp(`case:${SEARCH[0]}`));
  assert.doesNotMatch(h.files.get("/run/evidence.md") ?? "", new RegExp(`case:${HELD_OUT[0]}\\b`));
  assert.equal(h.files.get("/run/proposer.txt"), "{}");
});

test("on a subscription (unpriced), --max-trials bounds the run and tokens stand in for cost", async () => {
  const unpricedWin = (o: AbOptions) =>
    abReport(
      o.suite,
      o.only.map((id) =>
        HELD_OUT.includes(id)
          ? abCase(id, { passed: 3, unpriced: 3, tokens: 100 }, { passed: 3, unpriced: 3, tokens: 100 })
          : abCase(id, { passed: SEARCH.indexOf(id) < 2 ? 0 : 3, unpriced: 3, tokens: 100 }, { passed: 3, unpriced: 3, tokens: 105 }),
      ),
    );
  const h = harness({
    baselineCost: undefined,
    proposerCost: undefined,
    candidates: [candidate("Read before editing."), candidate("Batch reads.")],
    ab: unpricedWin,
  });
  const base = SEARCH.length * 3;
  const one = 2 * SEARCH.length * 3 + 2 * HELD_OUT.length * 3;
  const r = await runImprove(opts({ maxUsd: undefined, maxTrials: base + one }), h.deps);
  assert.equal(r.outcomes[0].status, "survived", r.outcomes[0].reason);
  assert.equal(r.outcomes[0].search?.costBasis, "tokens");
  assert.equal(r.outcomes[0].spentUsd, undefined);
  assert.equal(r.outcomes[1].status, "budget");
  assert.match(r.outcomes[1].reason ?? "", /needs \d+ trials, 0 left/);
  assert.equal(r.budget.trials, base + one);
  assert.match(renderReport(r), /spent \d+ trials, cost unknown \(unpriced\)/);
});

test("--max-usd on an unpriced baseline stops and points at --max-trials", async () => {
  const r = await runImprove(opts(), harness({ baselineCost: undefined, candidates: [candidate("a")] }).deps);
  assert.match(r.stopped ?? "", /use --max-trials/);
});

test("a trial limit below the baseline refuses to start at all", async () => {
  const h = harness({ candidates: [candidate("a")] });
  const r = await runImprove(opts({ maxUsd: undefined, maxTrials: 5 }), h.deps);
  assert.match(r.stopped ?? "", /budget: baseline needs \d+ trials, 5 left/);
});

test("a stage lost to infrastructure leaves the ledger verdict open", async () => {
  // Search would pass (+6) and the lost trial could still decide a case: open.
  const h = harness({
    candidates: [candidate("Read before editing.")],
    ab: (o) =>
      abReport(
        o.suite,
        // By id, not position: a confirmation re-runs one case on its own.
        // It loses trials again (a spent quota: 1 of 10 ran, and failed), so
        // lost trials still decide the case and the verdict stays open.
        o.only.map((id) =>
          id === SEARCH[2]
            ? o.trials === 10
              ? abCase(id, { passed: 10 }, { passed: 0, ran: 1 }, 10)
              : abCase(id, { passed: 3 }, { passed: 1, ran: 2 })
            : abCase(id, { passed: SEARCH.indexOf(id) >= 0 && SEARCH.indexOf(id) < 2 ? 0 : 3 }, { passed: 3 }),
        ),
        o.trials,
      ),
  });
  const r = await runImprove(opts(), h.deps);
  assert.equal(r.outcomes[0].status, "rejected");
  // One record per report: the stage, then its confirmation.
  assert.deepEqual(h.records.map((x) => x.extra.verdict), [null, null]);
  assert.match(h.records[0].extra.note ?? "", /inconclusive/);
});

test("a candidate that loses even with its lost trials counted its way is rejected, not left open", async () => {
  const h = harness({
    candidates: [candidate("Read before editing.")],
    ab: (o) => abReport(o.suite, o.only.map((id) => abCase(id, { passed: 3 }, { passed: 1, ran: 1 }))),
  });
  const r = await runImprove(opts(), h.deps);
  assert.deepEqual(h.records.map((x) => x.extra.verdict), ["rejected"]);
  assert.match(r.outcomes[0].reason ?? "", /even counting lost trials its way/);
});

test("a held-out flip decided by one trial is confirmed before it rejects", async () => {
  const flipId = HELD_OUT[0];
  const ab = (confirmed: number) => (o: AbOptions) =>
    o.trials === 10
      ? abReport(o.suite, o.only.map((id) => abCase(id, { passed: 7 }, { passed: confirmed }, 10)), 10)
      : winning((id) => abCase(id, { passed: id === flipId ? 2 : 3 }, { passed: id === flipId ? 1 : 3 }))(o);

  const cleared = harness({ candidates: [candidate("Read before editing.")], ab: ab(7) });
  const r1 = await runImprove(opts({ maxUsd: undefined, maxTrials: 10_000 }), cleared.deps);
  assert.equal(r1.outcomes[0].status, "survived", r1.outcomes[0].reason);
  const confirm = cleared.abCalls.find((c) => c.trials === 10);
  assert.deepEqual(confirm?.only, [flipId]);
  assert.equal(r1.outcomes[0].trials, 2 * 3 * (SEARCH.length + HELD_OUT.length) + 2 * 10);

  const stands = harness({ candidates: [candidate("Read before editing.")], ab: ab(4) });
  const r2 = await runImprove(opts({ maxUsd: undefined, maxTrials: 10_000 }), stands.deps);
  assert.equal(r2.outcomes[0].status, "rejected");
  assert.equal(stands.abCalls.filter((c) => c.trials === 10).length, 1, "confirmed once, not again");
});

test("under --max-usd, a one-trial flip is still confirmed, priced from what the case cost", async () => {
  const flipId = HELD_OUT[0];
  const ab = (o: AbOptions) =>
    o.trials === 10
      ? abReport(o.suite, o.only.map((id) => abCase(id, { passed: 7, cost: 0.1 }, { passed: 7, cost: 0.1 }, 10)), 10)
      : winning((id) => abCase(id, { passed: id === flipId ? 2 : 3 }, { passed: id === flipId ? 1 : 3 }))(o);

  const h = harness({ candidates: [candidate("Read before editing.")], ab });
  const r = await runImprove(opts({ maxUsd: 20 }), h.deps);
  assert.equal(r.outcomes[0].status, "survived", r.outcomes[0].reason);
  assert.deepEqual(h.abCalls.find((c) => c.trials === 10)?.only, [flipId]);

  // $0.10 per side for 3 trials → ~$0.67 for 10 per side; the held-out stage's
  // own spend counts though it is charged only when the stage ends.
  const tight = harness({ candidates: [candidate("Read before editing.")], ab });
  const logs: string[] = [];
  tight.deps.log = (l) => logs.push(l);
  const spentBeforeConfirm = 1 + 0.2 + 2 * SEARCH.length * 0.1 + 2 * HELD_OUT.length * 0.1;
  await runImprove(opts({ maxUsd: spentBeforeConfirm + 0.5 }), tight.deps);
  assert.equal(tight.abCalls.filter((c) => c.trials === 10).length, 0);
  assert.ok(logs.some((l) => /no confirmation run \(needs ~\$0\.67, \$0\.50 left\)/.test(l)), logs.join("\n"));
});

test("a stage stops at the first suite that decides it, and charges only what ran", async () => {
  // trajectory flips a case → final; coding is never run for that candidate.
  const h = harness({
    candidates: [candidate("Read before editing.")],
    ab: (o) =>
      abReport(o.suite, o.only.map((id, i) => abCase(id, { passed: 3 }, { passed: o.suite === "trajectory" && i === 2 ? 0 : 3 }))),
  });
  const r = await runImprove(opts({ suites: ["trajectory", "coding"], maxUsd: undefined, maxTrials: 10_000 }), h.deps);
  assert.equal(r.outcomes[0].status, "rejected");
  assert.deepEqual(h.abCalls.map((c) => c.suite), ["trajectory"]);
  assert.match(r.outcomes[0].reason ?? "", /majority pass → fail: .*; stopped early, not run: coding/);
  const trajectorySearch = r.splits[0].search.length;
  assert.equal(r.outcomes[0].trials, 2 * 3 * trajectorySearch);
  assert.equal(h.abCalls[0].retryInfra, 1, "retries reach eval ab");
});

test("retried trials count against the trial budget", async () => {
  const h = harness({
    candidates: [candidate("Read before editing.")],
    ab: (o) => abReport(o.suite, o.only.map((id, i) => ({ ...abCase(id, { passed: 3 }, { passed: 3 }), ...(i === 0 ? { retried: 2 } : {}) }))),
  });
  const r = await runImprove(opts({ maxUsd: undefined, maxTrials: 10_000 }), h.deps);
  assert.equal(r.outcomes[0].trials, 2 * 3 * SEARCH.length + 2);
});

test("the baseline is saved with each trial's session, even when the run stops right after it", async () => {
  const h = harness({ baselineCost: undefined, candidates: [candidate("a")] });
  await runImprove(opts(), h.deps);
  const saved = JSON.parse(h.files.get("/run/baseline.json") ?? "{}") as BaselineRecord;
  assert.equal(saved.version, BASELINE_VERSION);
  assert.equal(saved.model, "anthropic/claude-haiku-5-5");
  assert.equal(saved.trials, 3);
  assert.deepEqual(saved.suites.map((s) => s.suite), ["trajectory"]);
  assert.ok(saved.suites[0].cases.length > 0 && saved.suites[0].results.every((r) => r.trials.length === 3));
});

test("the proposer never sees a held-out id, even in a hand-written ledger note", async () => {
  const h = harness({ candidates: [] });
  const id = HELD_OUT[0];
  h.deps.ledger = () => [{ id: "x", hypothesis: `fixes ${id}`, note: `regressed ${id}`, verdict: "rejected" } as never];
  let seen = "";
  h.deps.propose = async (input) => ((seen = JSON.stringify(input.ledger)), { candidates: [], errors: [], raw: "{}" });
  await runImprove(opts(), h.deps);
  assert.ok(seen.includes("<held-out case>"), seen);
  assert.ok(!seen.includes(id), seen);
});

test("--proposer-mode agent writes the workdir and proposes from it, not from the digest", async () => {
  const h = harness({ candidates: [] });
  let digest = 0;
  let asked: { workdir: string; maxCandidates: number } | undefined;
  h.deps.propose = async () => (digest++, { candidates: [], errors: [], raw: "{}" });
  h.deps.proposeAgent = async (input) => ((asked = input), { candidates: [], errors: [], raw: "{}" });
  await runImprove(opts({ proposerMode: "agent" }), h.deps);
  assert.equal(digest, 0);
  assert.deepEqual(asked, { workdir: "/run/workdir", maxCandidates: 4 });
  assert.ok(h.files.has("/run/workdir/README.md"));
  assert.ok([...h.files.keys()].some((f) => /^\/run\/workdir\/cases\/trajectory\/[^/]+\/case\.md$/.test(f)));
  for (const id of HELD_OUT) {
    for (const [f, c] of h.files) if (f.startsWith("/run/workdir/")) assert.ok(!f.includes(id) && !c.includes(id), `${id} in ${f}`);
  }
});

test("the report checks a manifest's predictions against the search stage", async () => {
  const c = { ...candidate("Read before editing."), manifest: { rootCause: "skips the named file", targets: [SEARCH[0], SEARCH[2]], atRisk: [], readFiles: [] } };
  const h = harness({ candidates: [c], ab: winning((id) => abCase(id, { passed: 3 }, { passed: 3 })) });
  const r = await runImprove(opts(), h.deps);
  assert.deepEqual(r.outcomes[0].searchMoves?.length, SEARCH.length);
  assert.match(renderReport(r), new RegExp(`targets hit 1/2 \\(${SEARCH[0]}\\)`));
});
