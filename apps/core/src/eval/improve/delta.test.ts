import test from "node:test";
import assert from "node:assert/strict";
import { parsePlaybook } from "../../session/playbook.js";
import { applyDelta, checkDelta, nextRuleId, PLAYBOOK_MAX_CHARS, RULE_MAX_CHARS, type PlaybookDelta } from "./delta.js";

const HEADER = "<!--\nLearned rules.\n-->\n";
const BOOK = `${HEADER}- [pb-0001] Read a named file before searching for its usages.\n- [pb-0002] Stop once the user's question is answered.\n`;

const reason = (d: PlaybookDelta, md = BOOK) => {
  const r = checkDelta(d, md);
  return r.ok ? "ok" : r.reason;
};

test("add takes the next id and appends one line; nothing else moves", () => {
  const { md, id } = applyDelta(BOOK, { op: "add", text: "  Batch independent reads.  " });
  assert.equal(id, "pb-0003");
  assert.equal(md, `${BOOK}- [pb-0003] Batch independent reads.\n`);
  assert.equal(applyDelta(HEADER, { op: "add", text: "First." }).md, `${HEADER}- [pb-0001] First.\n`);
});

test("a removed id is never reused: the next id is past everything the ledger has seen", () => {
  const removed = applyDelta(BOOK, { op: "remove", id: "pb-0002" }).md;
  assert.equal(nextRuleId(parsePlaybook(removed).rules), "pb-0002", "the file alone would reuse it");
  assert.equal(applyDelta(removed, { op: "add", text: "New." }, ["pb-0002"]).id, "pb-0003");
  assert.equal(nextRuleId([], ["pb-0009", "not-an-id"]), "pb-0010");
});

test("edit and remove change exactly the named line", () => {
  const edited = applyDelta(BOOK, { op: "edit", id: "pb-0001", text: "Read every named file first." });
  assert.equal(edited.md, `${HEADER}- [pb-0001] Read every named file first.\n- [pb-0002] Stop once the user's question is answered.\n`);
  assert.equal(applyDelta(BOOK, { op: "remove", id: "pb-0001" }).md, `${HEADER}- [pb-0002] Stop once the user's question is answered.\n`);
  assert.throws(() => applyDelta(BOOK, { op: "edit", id: "pb-0099", text: "x" }), /no rule pb-0099/);
});

test("a well-formed delta passes the checks", () => {
  assert.equal(reason({ op: "add", text: "Batch independent reads into one response." }), "ok");
  assert.equal(reason({ op: "edit", id: "pb-0002", text: "Stop as soon as the answer is in hand." }), "ok");
  assert.equal(reason({ op: "remove", id: "pb-0001" }), "ok");
});

test("edit and remove must name a rule that exists", () => {
  assert.match(reason({ op: "edit", id: "pb-0042", text: "x" }), /no rule pb-0042/);
  assert.match(reason({ op: "remove", id: "pb-0042" }), /no rule pb-0042/);
});

test("a rule is one non-empty line within the budget", () => {
  assert.match(reason({ op: "add", text: "   " }), /empty rule/);
  assert.match(reason({ op: "add", text: "one\ntwo" }), /one line/);
  assert.match(reason({ op: "add", text: "x".repeat(RULE_MAX_CHARS + 1) }), new RegExp(`over ${RULE_MAX_CHARS}`));
  assert.equal(reason({ op: "add", text: "x".repeat(RULE_MAX_CHARS) }), "ok");
});

test("the whole playbook stays under its budget; removing is how to make room", () => {
  const full = HEADER + Array.from({ length: 6 }, (_, i) => `- [pb-000${i + 1}] ${String.fromCharCode(97 + i).repeat(330)}`).join("\n") + "\n";
  assert.match(reason({ op: "add", text: "z".repeat(100) }, full), new RegExp(`over ${PLAYBOOK_MAX_CHARS}: remove or merge`));
  assert.equal(reason({ op: "remove", id: "pb-0001" }, full), "ok");
});

test("an add repeating an existing rule is a near-duplicate; an edit to the same text is a no-op", () => {
  assert.match(
    reason({ op: "add", text: "Always read a named file before searching for its usages elsewhere." }),
    /near-duplicate of pb-0001: propose an edit/,
  );
  assert.match(reason({ op: "edit", id: "pb-0001", text: " Read a named file before searching for its usages. " }), /no-op/);
});
