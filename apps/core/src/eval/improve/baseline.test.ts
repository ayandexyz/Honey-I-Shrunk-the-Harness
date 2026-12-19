import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { BASELINE_VERSION, baselineRecord, loadBaselineRecord } from "./baseline.js";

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
