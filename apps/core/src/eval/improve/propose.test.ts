import test from "node:test";
import assert from "node:assert/strict";
import type { ExperimentRecord } from "../experiments.js";
import { parseCandidates, propose } from "./propose.js";
import { ledgerSummary } from "./propose-prompt.js";

const good = {
  hypothesis: "h",
  pattern: "p",
  evidence: ["case:a", "case:b"],
  kind: "append",
  text: "Do the thing.",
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
        { ...good, kind: "rewrite" },
        { ...good, kind: "replace-section" },
        { ...good, evidence: "case:a" },
        { ...good, text: "  " },
        { ...good, kind: "replace-section", section: "## Tools", text: "" },
      ],
    }),
    5,
  );
  assert.equal(candidates.length, 2);
  assert.deepEqual(errors, [
    "candidate 2: missing hypothesis",
    "candidate 3: unknown kind rewrite",
    "candidate 4: replace-section without section",
    "candidate 5: evidence is not a list of labels",
    "candidate 6: empty append",
  ]);
  assert.equal(candidates[1].section, "## Tools");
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
  assert.equal(result.candidates.length, 1);
  assert.equal(result.usage?.inputTokens, 10);
});

test("a manifest rides on its candidate; a malformed one is dropped and the candidate kept", () => {
  const base = { hypothesis: "h", pattern: "p", evidence: ["case:a", "case:b"], kind: "append", text: "t" };
  const { candidates, errors } = parseCandidates(
    JSON.stringify({ candidates: [{ ...base, manifest: { rootCause: "r", targets: ["case:a"] } }, { ...base, manifest: { targets: [] } }] }),
    4,
  );
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates[0].manifest?.targets, ["a"]);
  assert.equal(candidates[1].manifest, undefined);
  assert.deepEqual(errors, ["candidate 2: manifest without rootCause, kept without it"]);
});
