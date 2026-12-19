import test from "node:test";
import assert from "node:assert/strict";
import { checkManifest, flagUnread, keepSearchIds, parseManifest, renderManifest, settleManifests, type CaseMove } from "./manifest.js";

const move = (id: string, b: [number, number], c: [number, number]): CaseMove => ({
  suite: "trajectory",
  id,
  baseline: { passed: b[0], turns: b[1] },
  candidate: { passed: c[0], turns: c[1] },
});

test("a manifest parses with case: labels stripped, and a broken one says why", () => {
  assert.deepEqual(parseManifest({ rootCause: " reads too much ", targets: ["case:a"], readFiles: ["./README.md"] }), {
    rootCause: "reads too much",
    targets: ["a"],
    atRisk: [],
    readFiles: ["README.md"],
  });
  assert.equal(parseManifest({ targets: [] }), "manifest without rootCause");
  assert.equal(parseManifest({ rootCause: "x", atRisk: "a" }), "manifest atRisk is not a list of strings");
});

test("non-search ids are dropped and only counted; unread citations are flagged", () => {
  const m = parseManifest({ rootCause: "x", targets: ["a", "hidden"], atRisk: ["b"], readFiles: ["cases/t/a/trial-1.md", "README.md"] });
  assert.ok(typeof m !== "string");
  const kept = keepSearchIds(m, new Set(["a", "b"]));
  assert.equal(kept.dropped, 1);
  assert.deepEqual(kept.manifest.targets, ["a"]);
  assert.deepEqual(flagUnread(kept.manifest, ["./README.md"]).unread, ["cases/t/a/trial-1.md"]);
  assert.equal(flagUnread(kept.manifest, ["README.md", "cases/t/a/trial-1.md"]).unread, undefined);
});

test("settleManifests reports a dropped id by count, never by name", () => {
  const cs = [{ manifest: { rootCause: "x", targets: ["secret-held-out-id"], atRisk: [], readFiles: [] } }, {}];
  const notes = settleManifests(cs, new Set(["a"]), undefined);
  assert.deepEqual(notes, ["candidate 1: manifest named 1 case(s) outside the search split, dropped"]);
  assert.deepEqual(cs[0].manifest?.targets, []);
});

test("predictions are checked: a target hits on a pass or on fewer turns; losses are foreseen or not", () => {
  const m = { rootCause: "x", targets: ["a", "b", "c", "gone"], atRisk: ["d"], readFiles: [] };
  const check = checkManifest(m, [
    move("a", [1, 9], [3, 9]),
    move("b", [3, 20], [3, 14]),
    move("c", [3, 9], [3, 9]),
    move("d", [3, 9], [2, 9]),
    move("e", [2, 9], [1, 9]),
  ]);
  assert.deepEqual(check, { hit: ["a", "b"], missed: ["c", "gone"], foreseen: ["d"], unforeseen: ["e"] });
  const lines = renderManifest(m, check).join("\n");
  assert.match(lines, /targets hit 2\/4 \(a, b\); losses foreseen d, not foreseen e/);
  assert.match(renderManifest(m, undefined).join("\n"), /outcome: search not run/);
});
