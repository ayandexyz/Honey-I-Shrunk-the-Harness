import test from "node:test";
import assert from "node:assert/strict";
import { judgeStage } from "./acceptance.js";
import { abCase, abReport } from "./fixtures.test-util.js";

const verdict = (stage: "search" | "heldOut", cases: ReturnType<typeof abCase>[]) =>
  judgeStage(stage, [abReport("trajectory", cases)]);

test("search passes with net +2, no big drop, cost within 10%", () => {
  const v = verdict("search", [abCase("a", { passed: 1 }, { passed: 3, cost: 0.105 }), abCase("b", { passed: 3 }, { passed: 3 })]);
  assert.equal(v.pass, true, v.reason);
  assert.equal(v.reason, "passes 4 → 6");
});

test("search needs net +2: +1 is noise", () => {
  const v = verdict("search", [abCase("a", { passed: 1 }, { passed: 2 })]);
  assert.equal(v.pass, false);
  assert.match(v.reason, /net passes \+1: needs \+2, or no loss and 10% fewer turns/);
});

test("search rejects a case down by two even when the net is positive", () => {
  const v = verdict("search", [
    abCase("a", { passed: 0 }, { passed: 3 }),
    abCase("b", { passed: 1 }, { passed: 3 }),
    abCase("c", { passed: 1 }, { passed: 0 }),
    abCase("d", { passed: 3 }, { passed: 1 }),
  ]);
  assert.equal(v.pass, false);
  assert.match(v.reason, /majority pass → fail: trajectory\/d/);
});

test("a majority flip by one trial fails either stage", () => {
  for (const stage of ["search", "heldOut"] as const) {
    const v = verdict(stage, [abCase("a", { passed: 2 }, { passed: 1 }), abCase("b", { passed: 0 }, { passed: 3 })]);
    assert.equal(v.pass, false, stage);
    assert.match(v.reason, /majority pass → fail/);
  }
});

test("held-out only has to not lose passes", () => {
  assert.equal(verdict("heldOut", [abCase("a", { passed: 3 }, { passed: 3 })]).pass, true);
  const v = verdict("heldOut", [abCase("a", { passed: 1 }, { passed: 0 })]);
  assert.equal(v.pass, false);
  assert.match(v.reason, /held-out passes 1 → 0/);
});

test("held-out reasons count cases and never name them", () => {
  const v = verdict("heldOut", [abCase("secret-held-out-id", { passed: 3 }, { passed: 0 })]);
  assert.match(v.reason, /1 held-out case\(s\)/);
  assert.doesNotMatch(v.reason, /secret-held-out-id/);
});

test("an infrastructure failure makes the stage inconclusive", () => {
  const v = verdict("search", [abCase("a", { passed: 0 }, { passed: 2, ran: 2 }), abCase("b", { passed: 0 }, { passed: 3 })]);
  assert.equal(v.pass, false);
  assert.match(v.reason, /inconclusive: infrastructure failures in trajectory\/a/);
});

test("cost: over +10% fails", () => {
  const over = verdict("search", [abCase("a", { passed: 0, cost: 1 }, { passed: 3, cost: 1.2 })]);
  assert.match(over.reason, /cost \+20%, over \+10%/);
  assert.equal(over.costBasis, "usd");
});

test("unpriced sides compare tokens instead", () => {
  const ok = verdict("search", [abCase("a", { passed: 0, tokens: 100 }, { passed: 3, unpriced: 3, tokens: 105 })]);
  assert.equal(ok.pass, true, ok.reason);
  assert.equal(ok.costBasis, "tokens");
  const over = verdict("search", [abCase("a", { passed: 0, tokens: 100 }, { passed: 3, unpriced: 3, tokens: 130 })]);
  assert.match(over.reason, /tokens \+30%, over \+10%/);
});

test("cases from several suites are judged together", () => {
  const v = judgeStage("search", [
    abReport("trajectory", [abCase("a", { passed: 2 }, { passed: 3 })]),
    abReport("coding", [abCase("b", { passed: 2 }, { passed: 3 })]),
  ]);
  assert.equal(v.pass, true, v.reason);
});

test("lost trials, flips and big drops are final; a short net is not", () => {
  const lost = verdict("search", [abCase("a", { passed: 3 }, { passed: 1, ran: 1 })]);
  const flip = verdict("search", [abCase("a", { passed: 3 }, { passed: 1 })]);
  const drop = verdict("search", [abCase("a", { passed: 2 }, { passed: 0 }), abCase("b", { passed: 0 }, { passed: 3 })]);
  const short = verdict("search", [abCase("a", { passed: 1 }, { passed: 2 })]);
  assert.deepEqual([lost.final, flip.final, drop.final, short.final], [true, true, true, undefined]);
});

test("a flip one trial decided asks for confirmation; a clear one does not", () => {
  const close = verdict("heldOut", [abCase("a", { passed: 2 }, { passed: 1 })]);
  const clear = verdict("heldOut", [abCase("a", { passed: 3 }, { passed: 0 })]);
  assert.deepEqual(close.confirm, [{ suite: "trajectory", id: "a" }]);
  assert.equal(clear.confirm, undefined);
  assert.doesNotMatch(close.reason, /\ba\b/, "held-out reasons still name no case");
});

test("held-out down by exactly one pass asks for confirmation of the worse cases", () => {
  const v = verdict("heldOut", [abCase("a", { passed: 3 }, { passed: 3 }), abCase("b", { passed: 1 }, { passed: 0 })]);
  assert.equal(v.pass, false);
  assert.deepEqual(v.confirm, [{ suite: "trajectory", id: "b" }]);
});

test("search refuses any lost pass on a regression-set case, and confirms a one-trial loss", () => {
  const guarded = new Set(["trajectory/kept-fix"]);
  const cases = [abCase("kept-fix", { passed: 3 }, { passed: 2 }), abCase("b", { passed: 0 }, { passed: 3 })];
  const v = judgeStage("search", [abReport("trajectory", cases)], guarded);
  assert.equal(v.pass, false);
  assert.match(v.reason, /regression-set case lost a pass: trajectory\/kept-fix/);
  assert.equal(v.final, true);
  assert.deepEqual(v.confirm, [{ suite: "trajectory", id: "kept-fix" }]);
  assert.equal(verdict("search", cases).pass, true, "unlisted, the same report wins on net passes");
  // At a confirmation's 10 trials, 10 → 8 keeps the majority but is two passes, not one coin toss.
  const two = judgeStage("search", [abReport("trajectory", [abCase("kept-fix", { passed: 10 }, { passed: 8 }, 10)], 10)], guarded);
  assert.match(two.reason, /regression-set case lost a pass/);
  assert.equal(two.confirm, undefined);
});

test("the regression set is a search-stage rule only", () => {
  const guarded = new Set(["trajectory/a"]);
  const v = judgeStage("heldOut", [abReport("trajectory", [abCase("a", { passed: 3 }, { passed: 2 }), abCase("b", { passed: 0 }, { passed: 1 })])], guarded);
  assert.equal(v.pass, true, v.reason);
});
