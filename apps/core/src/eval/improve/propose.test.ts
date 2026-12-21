import test from "node:test";
import assert from "node:assert/strict";
import type { ExperimentRecord } from "../experiments.js";
import { parseCandidates, propose } from "./propose.js";
import { ledgerSummary } from "./propose-prompt.js";

const good = {
  hypothesis: "h",
  pattern: "p",
  evidence: ["case:a", "case:b"],
  delta: { op: "add", text: "Do the thing." },
};

test("parses a bare reply, a fenced one, and one with prose around it", () => {
  const body = JSON.stringify({ candidates: [good] });
  for (const raw of [body, "```json\n" + body + "\n```", `Here you go:\n${body}\nThanks.`]) {
    const { candidates, errors } = parseCandidates(raw, 5);
    assert.equal(candidates.length, 1, raw);
    assert.deepEqual(errors, []);
  }
});

test("an unparseable reply is one error, not a throw", () => {
  assert.deepEqual(parseCandidates("no json here", 5), {
    candidates: [],
    errors: ['reply is not {"candidates": [...]}'],
  });
  assert.equal(parseCandidates('{"candidates": "x"}', 5).errors.length, 1);
});

test("malformed candidates are dropped with a reason, the rest kept", () => {
  const { candidates, errors } = parseCandidates(
    JSON.stringify({
      candidates: [
        good,
        { ...good, hypothesis: "" },
        { ...good, delta: { op: "rewrite", text: "x" } },
        { ...good, delta: undefined, kind: "append", text: "the old contract" },
        { ...good, evidence: "case:a" },
        { ...good, delta: { op: "add", text: "  " } },
        { ...good, delta: { op: "edit", text: "no id" } },
        { ...good, delta: { op: "remove" } },
        { ...good, delta: { op: "remove", id: " pb-0002 " } },
      ],
    }),
    5,
  );
  assert.equal(candidates.length, 2);
  assert.deepEqual(errors, [
    "candidate 2: missing hypothesis",
    "candidate 3: unknown delta op rewrite",
    "candidate 4: missing delta",
    "candidate 5: evidence is not a list of labels",
    "candidate 6: add without text",
    "candidate 7: edit without id",
    "candidate 8: remove without id",
  ]);
  assert.deepEqual(candidates[1].delta, { op: "remove", id: "pb-0002" }, "whether the id exists is checkDelta's call");
});

test("candidates over the limit are reported, not silently cut", () => {
  const { candidates, errors } = parseCandidates(JSON.stringify({ candidates: [good, good, good] }), 2);
  assert.equal(candidates.length, 2);
  assert.deepEqual(errors, ["candidate 3: over the limit of 2"]);
});

test("ledgerSummary lists decided entries only", () => {
  const rec = (verdict: ExperimentRecord["verdict"], hypothesis: string, note?: string) =>
    ({ verdict, hypothesis, note }) as ExperimentRecord;
  assert.equal(
    ledgerSummary([rec("kept", "A", "worked"), rec(null, "B"), rec("rejected", "C")]),
    "- [kept] A — worked\n- [rejected] C",
  );
  assert.equal(ledgerSummary([rec(null, "B")]), "(empty)");
});

test("propose sends the evidence and returns usage alongside the parse", async () => {
  let seen = "";
  const result = await propose({
    systemMd: "## Tools\n\nUse tools.",
    playbookMd: "- [pb-0004] Batch reads.\n",
    evidenceMd: "### case:a (coding) — passed 0/3",
    ledger: [],
    maxCandidates: 3,
    complete: async (_system, prompt) => {
      seen = prompt;
      return { content: JSON.stringify({ candidates: [good] }), usage: { inputTokens: 10, outputTokens: 5 } };
    },
  });
  assert.match(seen, /at most 3 changes/);
  assert.match(seen, /case:a \(coding\)/);
  assert.match(seen, /# Current playbook \(what you may change\)\n\n- \[pb-0004\] Batch reads\./, "the proposer sees ids, to edit by");
  assert.equal(result.candidates.length, 1);
  assert.equal(result.usage?.inputTokens, 10);
});

test("a manifest rides on its candidate; a malformed one is dropped and the candidate kept", () => {
  const base = { hypothesis: "h", pattern: "p", evidence: ["case:a", "case:b"], delta: { op: "add", text: "t" } };
  const { candidates, errors } = parseCandidates(
    JSON.stringify({ candidates: [{ ...base, manifest: { rootCause: "r", targets: ["case:a"] } }, { ...base, manifest: { targets: [] } }] }),
    4,
  );
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates[0].manifest?.targets, ["a"]);
  assert.equal(candidates[1].manifest, undefined);
  assert.deepEqual(errors, ["candidate 2: manifest without rootCause, kept without it"]);
});
