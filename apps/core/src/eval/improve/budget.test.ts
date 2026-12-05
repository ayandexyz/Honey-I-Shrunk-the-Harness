import test from "node:test";
import assert from "node:assert/strict";
import { Budget } from "./budget.js";

test("a budget needs at least one limit", () => {
  assert.throws(() => new Budget(), /--max-usd or --max-trials/);
});

test("a trial limit refuses a stage that would overrun it, exactly", () => {
  const b = new Budget(undefined, 100);
  b.charge(60, undefined);
  assert.equal(b.refuse(40), null);
  assert.match(b.refuse(41) ?? "", /needs 41 trials, 40 left/);
});

test("a trial-only budget does not need prices", () => {
  const b = new Budget(undefined, 100);
  b.charge(10, undefined);
  assert.equal(b.unpriced, true);
  assert.equal(b.refuse(10, undefined), null);
});

test("a dollar limit refuses an unknown or too-large estimate", () => {
  const b = new Budget(5);
  b.charge(10, 3);
  assert.equal(b.refuse(10, 2), null);
  assert.match(b.refuse(10, 2.5) ?? "", /needs ~\$2\.50, \$2\.00 left/);
  assert.match(b.refuse(10, undefined) ?? "", /cost unknown/);
});

test("unpriced spend is charged at its estimate", () => {
  const b = new Budget(5);
  b.charge(10, undefined, 1.5);
  assert.equal(b.spentUsd, 1.5);
  assert.equal(b.unpriced, true);
});

test("both limits apply when both are set", () => {
  const b = new Budget(100, 20);
  assert.match(b.refuse(21, 1) ?? "", /trials/);
  assert.match(b.refuse(5, 101) ?? "", /\$/);
});
