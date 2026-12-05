import test from "node:test";
import assert from "node:assert/strict";
import type { Candidate } from "./candidate.js";
import { APPEND_MAX_CHARS, checkCandidate, type CheckContext } from "./checks.js";
import { buildVariant, sectionBodies, variantEnv } from "./variant.js";

const SYSTEM = "# FreeCode\n\n## Planning\n\nPlan first.\n\n## Tools\n\nUse tools.\n";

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
  systemMd: SYSTEM,
  priorVariants: [],
  ...over,
});

const cand = (over: Partial<Candidate> = {}): Candidate => ({
  hypothesis: "h",
  pattern: "p",
  evidence: ["case:a", "signal:warn:no_progress"],
  kind: "append",
  text: "Before editing a file you have not read this turn, read it.",
  ...over,
});

const reason = (c: Candidate, x = ctx()) => {
  const r = checkCandidate(c, x);
  return r.ok ? "ok" : r.reason;
};

test("a well-formed candidate passes", () => {
  assert.equal(reason(cand()), "ok");
});

test("an append over the cap is dropped", () => {
  assert.match(reason(cand({ text: "x ".repeat(APPEND_MAX_CHARS) })), /over 1500/);
});

test("replace-section must name an existing section and stay near its size", () => {
  assert.match(reason(cand({ kind: "replace-section", section: "## Nope" })), /no section/);
  assert.equal(reason(cand({ kind: "replace-section", section: "## Planning", text: "" })), "ok");
  assert.match(
    reason(cand({ kind: "replace-section", section: "## Planning", text: "y".repeat(APPEND_MAX_CHARS + 50) })),
    /grows the section/,
  );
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
});

test("generic file names and short shared phrases do not trip it", () => {
  assert.equal(reason(cand({ text: "Read package.json to find the test script before you fix the bug." })), "ok");
});

test("a variant the ledger already ran is dropped, whitespace and case aside", () => {
  const prior = buildVariant(cand(), SYSTEM).toUpperCase().replace(/ /g, "   ");
  assert.match(reason(cand(), ctx({ priorVariants: [prior] })), /already run/);
});

test("sectionBodies splits on ## headings only", () => {
  const s = sectionBodies(SYSTEM);
  assert.deepEqual([...s.keys()], ["## Planning", "## Tools"]);
  assert.equal(s.get("## Tools")?.trim(), "Use tools.");
});

test("buildVariant appends, or swaps one section's body and keeps the rest", () => {
  assert.equal(buildVariant(cand({ text: "  A rule. \n" }), SYSTEM), "A rule.\n");
  const swapped = buildVariant(cand({ kind: "replace-section", section: "## Planning", text: "Plan lightly." }), SYSTEM);
  assert.equal(swapped, "# FreeCode\n\n## Planning\n\nPlan lightly.\n\n## Tools\n\nUse tools.\n");
  assert.equal(variantEnv(cand()), "FREECODE_APPEND_SYSTEM_FILE");
  assert.equal(variantEnv(cand({ kind: "replace-section" })), "FREECODE_SYSTEM_FILE");
});
