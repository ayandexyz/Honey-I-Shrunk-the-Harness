import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { evalSessionIds, recentRealSessions } from "./sessions.js";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fc-improve-sessions-"));
}

function session(root: string, project: string, id: string, updatedAt: number | null): void {
  const dir = path.join(root, project, id);
  fs.mkdirSync(dir, { recursive: true });
  if (updatedAt !== null) fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id, updatedAt }));
}

test("evalSessionIds reads run history and A/B reports", () => {
  const home = tmp();
  fs.writeFileSync(path.join(home, "eval_runs.jsonl"), '{"trials":[{"sessionId":"r1"},{"sessionId": "r2"}]}\n');
  fs.mkdirSync(path.join(home, "eval-ab"));
  fs.writeFileSync(path.join(home, "eval-ab", "x.json"), '{"cases":[{"sessionId":"ab1"}]}');
  fs.writeFileSync(path.join(home, "eval-ab", "notes.txt"), '"sessionId":"ignored"');
  assert.deepEqual([...evalSessionIds(home)].sort(), ["ab1", "r1", "r2"]);
});

test("evalSessionIds is empty when nothing was ever run", () => {
  assert.equal(evalSessionIds(tmp()).size, 0);
});

test("recentRealSessions skips tmp projects, excluded ids, old and unreadable sessions", () => {
  const root = tmp();
  session(root, "home__me__repo", "keep-new", 300);
  session(root, "home__me__repo", "keep-old", 200);
  session(root, "home__me__repo", "too-old", 50);
  session(root, "home__me__repo", "eval-trial", 400);
  session(root, "home__me__repo", "no-meta", null);
  session(root, "tmp__freecode_h_eval_h_abc", "sandboxed", 500);
  const ids = recentRealSessions({ sinceMs: 100, exclude: new Set(["eval-trial"]), limit: 10, sessionsRoot: root });
  assert.deepEqual(ids, ["keep-new", "keep-old"]);
});

test("recentRealSessions keeps only the newest `limit`", () => {
  const root = tmp();
  for (let i = 0; i < 5; i++) session(root, "p", `s${i}`, 1000 + i);
  assert.deepEqual(recentRealSessions({ sinceMs: 0, exclude: new Set(), limit: 2, sessionsRoot: root }), ["s4", "s3"]);
});

test("recentRealSessions is empty when the store does not exist", () => {
  assert.deepEqual(
    recentRealSessions({ sinceMs: 0, exclude: new Set(), limit: 5, sessionsRoot: path.join(tmp(), "nope") }),
    [],
  );
});
