import test from "node:test";
import assert from "node:assert/strict";
import type { SerializedMessage } from "../../../session/store.js";
import type { ExperimentRecord } from "../../experiments.js";
import type { CaseResult, EvalCase, TrialResult } from "../../types.js";
import { BASELINE_VERSION, type BaselineRecord } from "../baseline.js";
import { buildWorkdir, WORKDIR_LIMITS, type WorkdirInput } from "./build.js";

const HELD = "secret-held-out-id";

const trial = (passed: boolean, turns: number, sessionId: string, extra: Partial<TrialResult> = {}): TrialResult =>
  ({ passed, reason: passed ? "ok" : "expected grep", turns, sessionId, ...extra }) as TrialResult;
const result = (id: string, trials: TrialResult[]): CaseResult => ({ id, trials, passed: false, consistent: false, quarantined: false });
const kase = (id: string, extra: Partial<EvalCase> = {}): EvalCase =>
  ({ id, prompt: `prompt of ${id}`, failureCategory: "tool-choice", whyModelBacked: "needs a model", expectTool: "grep", ...extra }) as EvalCase;

function input(results: Array<[EvalCase, CaseResult]>, over: Partial<WorkdirInput> = {}): WorkdirInput {
  const baseline: BaselineRecord = {
    version: BASELINE_VERSION,
    model: "m/x",
    trials: 3,
    ranAt: "2026-12-19T00:00:00.000Z",
    retried: 0,
    suites: [{ suite: "trajectory", cases: results.map(([k]) => k), results: results.map(([, r]) => r) }],
  };
  return {
    baseline,
    messages: (id) => [{ id: "m", role: "assistant", timestamp: 0, parts: [{ type: "text", content: `said in ${id}` }] } as SerializedMessage],
    systemMd: "# FreeCode",
    playbookMd: "- [pb-0001] Read first.\n",
    rules: "RULES",
    ledgerMd: "(empty)",
    ledger: [],
    variantText: () => undefined,
    isSearch: (_suite, id) => id !== HELD,
    heldOut: new Set([HELD]),
    homeDir: "/home/u",
    sandboxPrefix: "/tmp/freecode-eval-",
    ...over,
  };
}

const everything = (files: Map<string, string>) => [...files].map(([p, c]) => `${p}\n${c}`).join("\n");

test("a failing case gets every failed trial plus one pass for contrast", () => {
  const w = buildWorkdir(input([[kase("a"), result("a", [trial(false, 4, "s1"), trial(true, 3, "s2"), trial(false, 6, "s3")])]]));
  assert.deepEqual([...w.files.keys()].filter((p) => p.startsWith("cases/")).sort(), [
    "cases/trajectory/a/case.md",
    "cases/trajectory/a/trial-1.md",
    "cases/trajectory/a/trial-2.md",
    "cases/trajectory/a/trial-3.md",
  ]);
  assert.match(w.files.get("cases/trajectory/a/trial-3.md")!, /# Trial 3: failed in 6 turns[\s\S]*said in s3/);
  assert.match(w.files.get("cases/trajectory/a/case.md")!, /"expectTool": "grep"/);
  assert.doesNotMatch(w.files.get("cases/trajectory/a/case.md")!, /needs a model/, "suite bookkeeping stays out");
  assert.match(w.files.get("README.md")!, /\| cases\/trajectory\/a \| case:a \| failing \| 1\/3 \| 4\.3 \|[\s\S]*RULES/);
});

test("the slowest passing cases come with their longest trial only", () => {
  const cases: Array<[EvalCase, CaseResult]> = Array.from({ length: 7 }, (_, i) => [
    kase(`p${i}`),
    result(`p${i}`, [trial(true, i + 1, `p${i}-a`), trial(true, i + 10, `p${i}-b`)]),
  ]);
  const w = buildWorkdir(input(cases));
  assert.deepEqual(w.index.map((r) => r.path), ["p6", "p5", "p4", "p3", "p2"].map((id) => `cases/trajectory/${id}`));
  assert.match(w.files.get("README.md")!, /\| cases\/trajectory\/p6 \| case:p6 \|/, "the README says how to cite a case");
  assert.ok(w.files.has("cases/trajectory/p6/trial-2.md"));
  assert.ok(!w.files.has("cases/trajectory/p6/trial-1.md"));
});

test("a held-out case never reaches the workdir, from the baseline or from the ledger", () => {
  const prior = {
    id: "2026-12-19-trajectory-1",
    suite: "trajectory",
    hypothesis: "h",
    verdict: "rejected",
    note: `regressed ${HELD} once`,
    cases: [
      { id: "a", baseline: { passed: 3, ran: 3, turns: 9 }, candidate: { passed: 2, ran: 3, turns: 8 } },
      { id: HELD, baseline: { passed: 3, ran: 3, turns: 9 }, candidate: { passed: 0, ran: 3, turns: 9 } },
    ],
  } as unknown as ExperimentRecord;
  const w = buildWorkdir(
    input([[kase("a"), result("a", [trial(false, 3, "s1")])], [kase(HELD), result(HELD, [trial(false, 3, "s9")])]], {
      ledger: [prior],
      variantText: () => "Read first.",
    }),
  );
  assert.doesNotMatch(everything(w.files), new RegExp(HELD));
  assert.match(w.files.get("prior/2026-12-19-trajectory-1.md")!, /Read first\.[\s\S]*\| a \| 3\/3 → 2\/3 \| 9 → 8 \|/);
});

test("earlier sessions of a trial come first; a missing transcript says so", () => {
  const w = buildWorkdir(
    input([[kase("a"), result("a", [trial(false, 3, "last", { earlierSessionIds: ["first"] })])]], {
      messages: (id) => (id === "first" ? null : [{ id: "m", role: "user", timestamp: 0, parts: [{ type: "text", content: `in ${id}` }] } as SerializedMessage]),
    }),
  );
  assert.match(w.files.get("cases/trajectory/a/trial-1.md")!, /Session 1 of 2\n\n\(transcript not found\)[\s\S]*Session 2 of 2\n\n[\s\S]*in last/);
});

test("trial files past the byte limit are left out and listed in the README", () => {
  const saved = WORKDIR_LIMITS.maxBytes;
  WORKDIR_LIMITS.maxBytes = 1_000;
  try {
    const w = buildWorkdir(
      input([[kase("a"), result("a", [trial(false, 3, "s1"), trial(false, 3, "s2")])]], {
        messages: () => [{ id: "m", role: "assistant", timestamp: 0, parts: [{ type: "text", content: "y".repeat(600) }] } as SerializedMessage],
      }),
    );
    assert.deepEqual(w.cut, ["cases/trajectory/a/trial-2.md"]);
    assert.match(w.files.get("README.md")!, /Left out for size\n\n- cases\/trajectory\/a\/trial-2\.md/);
  } finally {
    WORKDIR_LIMITS.maxBytes = saved;
  }
});
