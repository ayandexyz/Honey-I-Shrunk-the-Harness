import test from "node:test";
import assert from "node:assert/strict";
import { redactHeldOut, splitSide, splitSuite } from "./split.js";

const ids = Array.from({ length: 600 }, (_, i) => `case-${i}`);

test("a case always lands on the same side", () => {
  for (const id of ids.slice(0, 50)) {
    assert.equal(splitSide("trajectory", id), splitSide("trajectory", id));
  }
});

test("about a third of cases are held out", () => {
  const { heldOut } = splitSuite("trajectory", ids, new Set());
  const share = heldOut.length / ids.length;
  assert.ok(share > 0.27 && share < 0.39, `held-out share ${share}`);
});

test("the suite name is part of the hash", () => {
  const a = ids.map((id) => splitSide("trajectory", id));
  const b = ids.map((id) => splitSide("coding", id));
  assert.notDeepEqual(a, b);
});

test("quarantined cases are in neither side", () => {
  const split = splitSuite("coding", ["a", "b", "c"], new Set(["b"]));
  assert.deepEqual(split.quarantined, ["b"]);
  assert.ok(!split.search.includes("b") && !split.heldOut.includes("b"));
  assert.equal(split.search.length + split.heldOut.length, 2);
});

test("every case lands in exactly one bucket, order kept", () => {
  const split = splitSuite("coding", ids, new Set(["case-3"]));
  const all = [...split.search, ...split.heldOut, ...split.quarantined];
  assert.equal(all.length, ids.length);
  assert.equal(new Set(all).size, ids.length);
  const searchOrder = split.search.map((id) => ids.indexOf(id));
  assert.deepEqual(searchOrder, [...searchOrder].sort((x, y) => x - y));
});

test("only search cases are guarded; a listed held-out or quarantined case is ignored", () => {
  const all = splitSuite("coding", ids, new Set());
  const [s, h] = [all.search[0], all.heldOut[0]];
  const split = splitSuite("coding", ids, new Set(["case-3"]), new Set([`coding/${s}`, `coding/${h}`, "coding/case-3", `trajectory/${all.search[1]}`]));
  assert.deepEqual(split.guarded, s === "case-3" ? [] : [s]);
});

test("held-out ids are redacted as whole ids, not as substrings", () => {
  const heldOut = new Set(["greeting-uses-no-tools"]);
  const text = "regressed greeting-uses-no-tools (2/3); greeting-uses-no-tools-v2 and my-greeting-uses-no-tools unchanged";
  assert.equal(
    redactHeldOut(text, heldOut),
    "regressed <held-out case> (2/3); greeting-uses-no-tools-v2 and my-greeting-uses-no-tools unchanged",
  );
});
