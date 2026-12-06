import test from "node:test";
import assert from "node:assert/strict";
import * as os from "os";
import type { RolloutEvent } from "../../rollout/types.js";
import type { CaseResult, EvalCase, TrialResult } from "../types.js";
import { caseEvidence, describeCall, LIMITS, sessionSignals, trialEvidence } from "./evidence.js";
import { renderEvidence } from "./render.js";

let seq = 0;
const base = () => ({ id: `e${seq}`, seq: seq++, aggregateID: "s", timestamp: seq });
const call = (tool: string, args: Record<string, unknown>) =>
  ({ ...base(), type: "function.call", turnId: "t", tool, args }) as unknown as RolloutEvent;
const denied = (tool: string, source: string) =>
  ({ ...base(), type: "function.denied", turnId: "t", tool, args: {}, source, reason: "no" }) as unknown as RolloutEvent;
const warned = (reason: string, count = 3) =>
  ({ ...base(), type: "loop.warned", turnId: "t", reason, count, reminded: true }) as unknown as RolloutEvent;
const modelError = () => ({ ...base(), type: "model.error", message: "529" }) as unknown as RolloutEvent;

const trial = (passed: boolean, sessionId?: string, infra?: true): TrialResult => ({
  passed,
  reason: passed ? "ok" : "expected tool grep, saw read",
  durationMs: 1,
  inputTokens: 0,
  outputTokens: 0,
  ...(sessionId ? { sessionId } : {}),
  ...(infra ? { infra } : {}),
});
const result = (trials: TrialResult[]): CaseResult => ({
  id: "c1",
  trials,
  passed: false,
  consistent: false,
  quarantined: false,
});
const kase = { id: "c1", prompt: "find the config loader" } as EvalCase;

test("describeCall shows the primary arg, cut to the limit", () => {
  assert.equal(describeCall("bash", { command: "git  status\n" }), "bash(git status)");
  const long = describeCall("read", { file_path: "x".repeat(500) });
  assert.ok(long.length <= LIMITS.argChars + "read(…)".length);
  assert.equal(describeCall("todowrite", { todos: [] }), 'todowrite({"todos":[]})');
  assert.equal(describeCall("read", { filePath: "a.ts" }), "read(a.ts)");
  assert.equal(describeCall("grep", { pattern: "foo", path: "/repo" }), "grep(foo)");
});

test("describeCall writes the home dir as ~", () => {
  assert.equal(
    describeCall("bash", { command: `cd ${os.homedir()}/repo && ls ${os.homedir()}` }),
    "bash(cd ~/repo && ls ~)",
  );
});

test("describeCall drops an arg that looks like a secret", () => {
  assert.equal(
    describeCall("bash", { command: "export API_KEY=sk-abcdefghijklmnop" }),
    "bash([redacted])",
  );
});

test("trialEvidence keeps the call tail, refusals and warnings, and skips model errors", () => {
  const events = [
    ...Array.from({ length: 20 }, (_, i) => call("read", { file_path: `f${i}` })),
    denied("edit", "mode"),
    warned("repeated_identical_tool"),
    modelError(),
  ];
  const t = trialEvidence("why", events);
  assert.equal(t.calls.length, LIMITS.callsPerTrial + 1);
  assert.match(t.calls[0], /8 earlier calls/);
  assert.equal(t.calls.at(-1), "read(f19)");
  assert.deepEqual(t.denied, ["edit({}): mode"]);
  assert.deepEqual(t.warnings, ["repeated_identical_tool×3"]);
});

test("caseEvidence is null when every scored trial passed; infra failures don't count", () => {
  const load = () => [];
  assert.equal(caseEvidence("trajectory", kase, result([trial(true), trial(false, undefined, true)]), load), null);
});

test("caseEvidence reports scored passes and at most trialsPerCase failures", () => {
  const logs: Record<string, RolloutEvent[]> = { s1: [call("read", { file_path: "a" })] };
  const ev = caseEvidence(
    "trajectory",
    kase,
    result([trial(false, "s1"), trial(false, "missing"), trial(false), trial(true), trial(false, undefined, true)]),
    (id) => logs[id] ?? null,
  );
  assert.ok(ev);
  assert.equal(ev.passed, 1);
  assert.equal(ev.ran, 4);
  assert.equal(ev.trials.length, LIMITS.trialsPerCase);
  assert.deepEqual(ev.trials[0].calls, ["read(a)"]);
  assert.deepEqual(ev.trials[1].calls, []);
});

test("sessionSignals counts occurrences and sessions, with examples of the lead-up", () => {
  const s1 = [call("grep", { pattern: "x" }), warned("repeated_error"), warned("repeated_error")];
  const s2 = [call("bash", { command: "ls" }), warned("repeated_error"), denied("bash", "rule")];
  const signals = sessionSignals([{ id: "a", events: s1 }, { id: "b", events: s2 }]);
  const err = signals.find((s) => s.signal === "warn:repeated_error");
  assert.ok(err);
  assert.equal(err.occurrences, 3);
  assert.equal(err.sessions, 2);
  assert.deepEqual(err.examples, [["grep(x)"], ["bash(ls)"]]);
  assert.equal(signals[0], err, "sorted by sessions affected");
  assert.equal(signals.find((s) => s.signal === "denied:rule")?.sessions, 1);
});

test("sessionSignals caps examples per signal", () => {
  const sessions = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, events: [warned("no_progress")] }));
  const [s] = sessionSignals(sessions);
  assert.equal(s.sessions, 6);
  assert.equal(s.examples.length, LIMITS.examplesPerSignal);
});

test("renderEvidence never exceeds its budget and says when it cut", () => {
  const failing = Array.from({ length: 40 }, (_, i) => ({
    suite: "coding",
    caseId: `case-${i}`,
    prompt: "p".repeat(500),
    passed: 0,
    ran: 3,
    meanTurns: 4,
    trials: [{ reason: "r", calls: Array(12).fill("read(x)"), denied: [], warnings: [] }],
  }));
  const out = renderEvidence({ failing, passing: ["a"], slow: [], signals: [], sessionCount: 0, sinceDays: 14 }, 5_000);
  assert.ok(out.length <= 5_000, `length ${out.length}`);
  assert.match(out, /evidence truncated: \d+ more block/);
});

test("renderEvidence shows every section when it fits", () => {
  const out = renderEvidence({
    failing: [],
    passing: ["a", "b"],
    slow: [
      {
        suite: "coding",
        caseId: "b",
        prompt: "p",
        passed: 3,
        ran: 3,
        meanTurns: 7,
        trials: [{ reason: "passed in 9 turns", calls: ["read(a)"], denied: [], warnings: [] }],
      },
    ],
    signals: [{ signal: "warn:no_progress", occurrences: 2, sessions: 1, examples: [["read(a)"]] }],
    sessionCount: 5,
    sinceDays: 14,
  });
  assert.match(out, /Failing eval cases \(0\)/);
  assert.match(out, /Passing but slow .*\(1\)\n\n### case:b \(coding\) — passed 3\/3, 7\.0 turns on average/);
  assert.match(out, /Longest trial 1: passed in 9 turns/);
  assert.match(out, /must not break \(2\)\n\ncase:a, case:b/);
  assert.match(out, /### signal:warn:no_progress — 2× in 1 session/);
  assert.doesNotMatch(out, /truncated/);
});
