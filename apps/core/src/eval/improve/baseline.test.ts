import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { AbReport } from "../ab-run.js";
import { BASELINE_VERSION, baselineFromAb, baselineRecord, loadBaselineRecord } from "./baseline.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "improve-baseline-"));

test("a baseline record round-trips with its trials' sessions", () => {
  const file = path.join(dir(), "baseline.json");
  const record = baselineRecord(
    {
      retried: 1,
      costUsd: 0.5,
      suites: [
        {
          suite: "trajectory",
          cases: [{ id: "a", prompt: "find x" } as never],
          results: [{ id: "a", trials: [{ passed: false, reason: "no grep", sessionId: "s-1" } as never], passed: false, consistent: true, quarantined: false }],
        },
      ],
    },
    "minimax/MiniMax-M3",
    1,
    "2026-12-19T00:00:00.000Z",
  );
  fs.writeFileSync(file, JSON.stringify(record));
  const back = loadBaselineRecord(file);
  assert.deepEqual(back, record);
  assert.equal(back.suites[0].results[0].trials[0].sessionId, "s-1");
});

test("loading refuses a file that is not this version's record", () => {
  const d = dir();
  for (const [name, body] of [["old.json", { version: 0, suites: [] }], ["junk.json", { version: BASELINE_VERSION }]] as const) {
    fs.writeFileSync(path.join(d, name), JSON.stringify(body));
    assert.throws(() => loadBaselineRecord(path.join(d, name)), /not a version 1 baseline record/);
  }
});

const abTrial = (passed: boolean, sessionId: string) => ({ passed, reason: passed ? "ok" : "no", sessionId, costUsd: 0.1 }) as never;
const abReportOf = (cases: AbReport["cases"]): AbReport =>
  ({ suite: "trajectory", ranAt: "2026-12-19T00:00:00.000Z", trials: 2, sides: {}, served: {}, cases }) as never;

test("a baseline frozen from an A/B report keeps the baseline side's search cases only", () => {
  const report = abReportOf([
    { id: "a", resolved: { baseline: { provider: "minimax", model: "MiniMax-M3" } }, trialResults: { baseline: [abTrial(false, "s1"), abTrial(false, "s2")], candidate: [abTrial(true, "c1")] } },
    { id: "held", trialResults: { baseline: [abTrial(true, "s3")], candidate: [] } },
    { id: "gone", trialResults: { baseline: [abTrial(true, "s4")], candidate: [] } },
  ] as never);
  const r = baselineFromAb(
    [report],
    () => [{ id: "a", prompt: "find x" }, { id: "held", prompt: "y" }] as never,
    (_s, id) => id !== "held",
  );
  assert.equal(r.model, "minimax/MiniMax-M3");
  assert.equal(r.trials, 2);
  assert.deepEqual(r.suites[0].cases.map((c) => c.id), ["a"], "held-out and since-deleted cases are left out");
  assert.deepEqual(r.suites[0].results[0].trials.map((t) => t.sessionId), ["s1", "s2"], "baseline side, not candidate");
  assert.equal(r.suites[0].results[0].passed, false);
  assert.ok(Math.abs((r.costUsd ?? 0) - 0.2) < 1e-9);
});

test("reports from different baseline models refuse to freeze into one baseline", () => {
  const one = (model: string) =>
    abReportOf([{ id: "a", resolved: { baseline: { provider: "minimax", model } }, trialResults: { baseline: [abTrial(true, model)], candidate: [] } }] as never);
  assert.throws(
    () => baselineFromAb([one("MiniMax-M3"), one("MiniMax-M4")], () => [{ id: "a", prompt: "p" }] as never, () => true),
    /different baseline models/,
  );
});
