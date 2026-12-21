import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { cacheFile, REUSE_MS } from "./cache.js";
import { CURRENT_ENOUGH_MS, lapsed, measure, RATE_LIMITED } from "./measure.js";
import { LimitsError, type Measured } from "./types.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "usage-limits-"));
const week = { label: "Weekly (7-day)", percent: 0.4, resetsAt: "2026-12-28T00:00:00.000Z" };

function opts(d: string, probe: () => Promise<Measured>, now: number, force = false) {
  return { id: "claude", name: "Anthropic (Claude)", credential: "acct-1", force, probe, now: () => now, dir: d };
}

test("a fresh probe is cached, reused under five minutes, and re-probed after", async () => {
  const d = dir();
  let calls = 0;
  const probe = async () => (calls++, { limits: [week], plan: "Max" });
  const t0 = Date.parse("2026-12-22T00:00:00Z");
  const first = await measure(opts(d, probe, t0));
  assert.deepEqual([first.stale, first.plan, first.limits], [false, "Max", [week]]);
  await measure(opts(d, probe, t0 + REUSE_MS - 1));
  assert.equal(calls, 1, "reused");
  await measure(opts(d, probe, t0 + REUSE_MS - 1, true));
  assert.equal(calls, 2, "--force skips the reuse window");
  await measure(opts(d, probe, t0 + 2 * REUSE_MS));
  assert.equal(calls, 3);
  assert.doesNotMatch(fs.readFileSync(cacheFile("claude", "acct-1", d), "utf-8"), /acct-1/, "the credential is never stored");
});

test("a failed probe shows the last good limits, stale, with why", async () => {
  const d = dir();
  const t0 = Date.parse("2026-12-22T00:00:00Z");
  await measure(opts(d, async () => ({ limits: [week] }), t0));
  const failed = await measure(opts(d, async () => Promise.reject(new LimitsError("Couldn't reach it.", "Offline")), t0 + REUSE_MS));
  assert.deepEqual([failed.stale, failed.status, failed.help, failed.limits], [true, "Offline", "Couldn't reach it.", [week]]);
  assert.equal(failed.fetchedAt, new Date(t0).toISOString());

  const none = await measure({ ...opts(dir(), async () => Promise.reject(new LimitsError("no", "Offline")), t0) });
  assert.deepEqual([none.stale, none.limits], [true, []], "nothing cached: no limits, still says why");
});

test("a rate-limited re-check of recent numbers is not stale; of old numbers it is", async () => {
  const d = dir();
  const t0 = Date.parse("2026-12-22T00:00:00Z");
  await measure(opts(d, async () => ({ limits: [week] }), t0));
  const refused = async () => Promise.reject(new LimitsError("slow down", RATE_LIMITED));
  assert.equal((await measure(opts(d, refused, t0 + CURRENT_ENOUGH_MS - 1))).stale, false);
  assert.equal((await measure(opts(d, refused, t0 + CURRENT_ENOUGH_MS + 1))).stale, true);
});

test("a window whose reset has passed shows zero, not its old share", async () => {
  const d = dir();
  const t0 = Date.parse("2026-12-27T00:00:00Z");
  await measure(opts(d, async () => ({ limits: [week] }), t0));
  const later = await lapsed({ id: "claude", name: "Anthropic (Claude)", credential: "acct-1", now: () => Date.parse("2026-12-29T00:00:00Z"), dir: d }, "Limits paused", "refresh it");
  assert.deepEqual(later.limits, [{ label: "Weekly (7-day)", percent: 0 }]);
  assert.deepEqual([later.stale, later.status], [true, "Limits paused"]);
});

test("a bug in a probe is not swallowed as a provider failure", async () => {
  await assert.rejects(measure(opts(dir(), async () => Promise.reject(new TypeError("oops")), Date.now())), TypeError);
});
