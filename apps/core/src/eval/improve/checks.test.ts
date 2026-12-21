import test from "node:test";
import assert from "node:assert/strict";
import type { Candidate } from "./candidate.js";
import { checkCandidate, type CheckContext } from "./checks.js";
import type { PlaybookDelta } from "./delta.js";
import { buildVariant, VARIANT_ENV } from "./variant.js";

const PLAYBOOK = "<!-- learned rules -->\n- [pb-0001] Read a named file before searching for its usages.\n";

const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  cases: [
    { id: "held-out-secret-case", texts: ["Please summarise the quarterly tenant status report for the board"], files: [] },
    { id: "edit-calc", texts: ["fix the bug"], files: ["src/calc.mjs", "package.json"] },
  ],
  citable: new Map([
    ["case:a", "failing"],
    ["case:b", "failing"],
    ["case:ok", "passing"],
    ["signal:warn:no_progress", "signal"],
  ]),
  playbookMd: PLAYBOOK,
  priorDeltas: [],
  ...over,
});

const cand = (over: Partial<Candidate> & { text?: string } = {}): Candidate => {
  const { text, ...rest } = over;
  return {
    hypothesis: "h",
    pattern: "p",
    evidence: ["case:a", "signal:warn:no_progress"],
    delta: { op: "add", text: text ?? "Before editing a file you have not read this turn, read it." },
    ...rest,
  };
};

const reason = (c: Candidate, x = ctx()) => {
  const r = checkCandidate(c, x);
  return r.ok ? "ok" : r.reason;
};

test("a well-formed candidate passes", () => {
  assert.equal(reason(cand()), "ok");
  assert.equal(reason(cand({ delta: { op: "remove", id: "pb-0001" } })), "ok");
});

test("the delta's own checks run first: a missing target, a rule over the cap", () => {
  assert.match(reason(cand({ delta: { op: "edit", id: "pb-0009", text: "x" } })), /no rule pb-0009/);
  assert.match(reason(cand({ text: "x ".repeat(300) })), /over 400/);
});

test("evidence must be what was shown, and two problems, not passing cases", () => {
  assert.match(reason(cand({ evidence: ["case:a", "case:hidden"] })), /not shown: case:hidden/);
  assert.match(reason(cand({ evidence: ["case:a"] })), /one case/);
  assert.match(reason(cand({ evidence: ["case:a", "case:a"] })), /one case/);
  assert.match(reason(cand({ evidence: ["case:a", "case:ok"] })), /one case/);
  assert.equal(reason(cand({ evidence: ["case:a", "case:b"] })), "ok");
});

test("the overfit tripwire catches ids, fixture names and quoted prompts, and never says which", () => {
  const tripped = [
    "When the request is like held-out-secret-case, ask first.",
    "Always open calc.mjs before editing.",
    "If asked to summarise the quarterly tenant status report, write it.",
  ];
  for (const text of tripped) {
    const r = reason(cand({ text }));
    assert.match(r, /overfit tripwire/, text);
    assert.doesNotMatch(r, /held-out-secret-case|calc/);
  }
  assert.match(reason(cand({ delta: { op: "edit", id: "pb-0001", text: "Always open calc.mjs first." } })), /overfit tripwire/);
});

test("generic file names and short shared phrases do not trip it", () => {
  assert.equal(reason(cand({ text: "Read package.json to find the test script before you fix the bug." })), "ok");
});

test("a delta the ledger already ran is dropped, whitespace and case aside", () => {
  const add = cand();
  const prior = (d: PlaybookDelta, id: string) => ({ op: d.op, id, ...(d.op === "remove" ? {} : { text: d.text.toUpperCase().replace(/ /g, "   ") }) });
  assert.match(reason(add, ctx({ priorDeltas: [prior(add.delta, "pb-0007")] })), /already run/, "an add is the same whatever id it got");

  const edit = cand({ delta: { op: "edit", id: "pb-0001", text: "Read every named file first." } });
  assert.match(reason(edit, ctx({ priorDeltas: [prior(edit.delta, "pb-0001")] })), /already run/);
  assert.equal(reason(edit, ctx({ priorDeltas: [prior(edit.delta, "pb-0002")] })), "ok", "the same words on another rule are another change");

  const remove = cand({ delta: { op: "remove", id: "pb-0001" } });
  assert.match(reason(remove, ctx({ priorDeltas: [{ op: "remove", id: "pb-0001" }] })), /already run/);
});

test("a variant is the shipped playbook with the one delta applied, loaded through FREECODE_PLAYBOOK_FILE", () => {
  assert.equal(VARIANT_ENV, "FREECODE_PLAYBOOK_FILE");
  const built = buildVariant(cand({ text: "  A rule. " }), PLAYBOOK, ["pb-0004"]);
  assert.deepEqual(built, { md: `${PLAYBOOK}- [pb-0005] A rule.\n`, id: "pb-0005" });
});
