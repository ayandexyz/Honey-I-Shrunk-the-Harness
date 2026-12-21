import test from "node:test";
import assert from "node:assert/strict";
import type { ExperimentRecord } from "../experiments.js";
import { applyDelta } from "./delta.js";
import { applyRecord, idsUsedBefore, recordedDelta, variantPathOf } from "./playbook-apply.js";

const BOOK = "<!-- rules -->\n- [pb-0001] Read first.\n";

/** An entry as score.ts writes it, with the variant it built from `BOOK` and `everUsed`. */
function scored(delta: Parameters<typeof applyDelta>[1], everUsed: string[], over: Partial<ExperimentRecord> = {}) {
  const built = applyDelta(BOOK, delta, everUsed);
  const record = {
    id: "2026-12-30-trajectory-1",
    ranAt: "2026-12-30T01:00:00Z",
    improveRun: "run-x",
    verdict: null,
    sides: { baseline: {}, candidate: { "env:FREECODE_PLAYBOOK_FILE": "evals/prompt-variants/auto/run-x-1.md" } },
    playbookDelta: { op: delta.op, id: built.id, ...(delta.op === "remove" ? {} : { text: delta.text }) },
    ...over,
  } as ExperimentRecord;
  return { record, variant: built.md };
}

test("a survivor is written exactly as it was scored, on the id it was scored with", () => {
  const { record, variant } = scored({ op: "add", text: "Stop once answered." }, ["pb-0004"]);
  assert.equal(record.playbookDelta?.id, "pb-0005");
  const r = applyRecord({ record, current: BOOK, variant, everUsed: ["pb-0004"] });
  assert.deepEqual(r, { ok: true, md: variant, id: "pb-0005", op: "add" });
  assert.equal(variantPathOf(record), "evals/prompt-variants/auto/run-x-1.md");
});

test("the ids an add was scored against are the ledger's as of its run's start, its own run excluded", () => {
  const rec = (id: string, ranAt: string, run: string, ruleId: string) =>
    ({ id, ranAt, improveRun: run, playbookDelta: { op: "add", id: ruleId, text: "t" } }) as ExperimentRecord;
  const ledger = [
    rec("old", "2026-12-29T00:00:00Z", "run-w", "pb-0004"),
    rec("mine-search", "2026-12-30T01:00:00Z", "run-x", "pb-0005"),
    rec("mine-heldout", "2026-12-30T02:00:00Z", "run-x", "pb-0005"),
    rec("later", "2026-12-31T00:00:00Z", "run-y", "pb-0006"),
  ];
  assert.deepEqual(idsUsedBefore(ledger, ledger[2]), ["pb-0004"], "not its own pb-0005, not a later run's");
});

test("a playbook that moved since the run is refused: applying now would ship unscored text", () => {
  const { record, variant } = scored({ op: "edit", id: "pb-0001", text: "Read every named file first." }, []);
  const moved = `${BOOK}- [pb-0002] A rule kept after this ran.\n`;
  const r = applyRecord({ record, current: moved, variant, everUsed: [] });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.reason : "", /changed since .* never scored: re-run it/);

  const gone = applyRecord({ record, current: "<!-- rules -->\n", variant, everUsed: [] });
  assert.match(!gone.ok ? gone.reason : "", /no rule pb-0001 in the playbook: the playbook has changed since/);
});

test("applying twice is refused, not a duplicate rule", () => {
  const { record, variant } = scored({ op: "add", text: "Stop once answered." }, []);
  const once = applyRecord({ record, current: BOOK, variant, everUsed: [] });
  assert.ok(once.ok);
  assert.equal(applyRecord({ record, current: once.ok ? once.md : "", variant, everUsed: [] }).ok, false);
});

test("rejected entries, pre-M3 entries and lost variant files are refused with the reason", () => {
  const { record, variant } = scored({ op: "remove", id: "pb-0001" }, []);
  const reason = (o: Parameters<typeof applyRecord>[0]) => {
    const r = applyRecord(o);
    return r.ok ? "ok" : r.reason;
  };
  assert.equal(reason({ record, current: BOOK, variant, everUsed: [] }), "ok");
  assert.match(reason({ record: { ...record, verdict: "rejected" }, current: BOOK, variant, everUsed: [] }), /was rejected/);
  assert.match(reason({ record: { ...record, playbookDelta: undefined }, current: BOOK, variant, everUsed: [] }), /no playbook delta/);
  assert.match(reason({ record, current: BOOK, variant: undefined, everUsed: [] }), /variant file .* is gone/);
  assert.deepEqual(recordedDelta(record), { op: "remove", id: "pb-0001" });
});
