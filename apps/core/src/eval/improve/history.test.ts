import test from "node:test";
import assert from "node:assert/strict";
import type { ExperimentRecord } from "../experiments.js";
import { historyLine, renderHistory, ruleHistory } from "./history.js";
import { playbookForProposer } from "./propose-prompt.js";

const rec = (
  id: string,
  ranAt: string,
  run: string,
  delta: ExperimentRecord["playbookDelta"],
  verdict: ExperimentRecord["verdict"],
): ExperimentRecord => ({ id, ranAt, improveRun: run, playbookDelta: delta, verdict }) as ExperimentRecord;

// run-a adds pb-0001 (kept, both stages); run-b tries an edit of it (rejected)
// and adds pb-0002 (rejected); run-c removes pb-0003 (kept, so it is gone).
const LEDGER = [
  rec("a-traj", "2026-12-23T01:00:00Z", "run-a", { op: "add", id: "pb-0001", text: "Read first." }, "kept"),
  rec("a-held", "2026-12-23T02:00:00Z", "run-a", { op: "add", id: "pb-0001", text: "Read first." }, "kept"),
  rec("b-1", "2026-12-24T01:00:00Z", "run-b", { op: "edit", id: "pb-0001", text: "Read all first." }, "rejected"),
  rec("b-2", "2026-12-24T02:00:00Z", "run-b", { op: "add", id: "pb-0002", text: "Stop early." }, "rejected"),
  rec("c-1", "2026-12-25T01:00:00Z", "run-c", { op: "remove", id: "pb-0003" }, "kept"),
  { id: "manual-ab", ranAt: "2026-12-25T05:00:00Z", verdict: "kept" } as ExperimentRecord,
];
const PLAYBOOK = "<!-- rules -->\n- [pb-0001] Read first.\n";

test("the ledger folds to one history per rule, live rules first, removed and never-kept ones after", () => {
  const h = ruleHistory(LEDGER, PLAYBOOK);
  assert.deepEqual(h.map((x) => [x.id, x.text, x.events.length, x.lastKept?.slice(0, 10), x.runsSinceKept]), [
    ["pb-0001", "Read first.", 3, "2026-12-23", 2],
    ["pb-0002", undefined, 1, undefined, 3],
    ["pb-0003", undefined, 1, "2026-12-25", 0],
  ]);
  assert.equal(historyLine(h[0]), "kept 2, rejected 1; last kept 2026-12-23, 2 run(s) since", "its own run's later entries do not count as a run since");
  assert.equal(historyLine(h[1]), "rejected 1; never kept by a run");
});

test("the report table names every rule and what happened to it", () => {
  assert.deepEqual(renderHistory(ruleHistory(LEDGER, PLAYBOOK)), [
    "| rule | now | history |",
    "|---|---|---|",
    "| pb-0001 | Read first. | kept 2, rejected 1; last kept 2026-12-23, 2 run(s) since |",
    "| pb-0002 | _removed_ | rejected 1; never kept by a run |",
    "| pb-0003 | _removed_ | kept 1; last kept 2026-12-25, 0 run(s) since |",
  ]);
  assert.deepEqual(renderHistory([]), ["(no rules yet)"]);
});

test("the proposer sees each live rule with its id and history, so a stale one reads as a remove candidate", () => {
  assert.equal(
    playbookForProposer(PLAYBOOK, LEDGER),
    "- [pb-0001] Read first.\n  (kept 2, rejected 1; last kept 2026-12-23, 2 run(s) since)",
  );
  assert.equal(playbookForProposer(PLAYBOOK), "- [pb-0001] Read first.", "no ledger, no history line");
  assert.equal(playbookForProposer("<!-- rules -->\n", LEDGER), "(empty: no rules yet)");
});
