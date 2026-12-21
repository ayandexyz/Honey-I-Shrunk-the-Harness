import test from "node:test";
import assert from "node:assert/strict";
import { parseClaudeUsage, utilization } from "./claude.js";
import { parseCodexUsage, windowLabel } from "./codex.js";
import { parseMiniMaxRemains } from "./minimax.js";
import { LimitsError } from "./types.js";

test("Claude: five_hour and seven_day are percentages, model-scoped weeks come from limits[]", () => {
  const limits = parseClaudeUsage({
    five_hour: { utilization: 22, resets_at: "2026-12-21T21:10:00Z" },
    seven_day: { utilization: 12.5, resets_at: "2026-12-28T06:00:00+00:00" },
    seven_day_oauth_apps: { utilization: 99 },
    seven_day_opus: null,
    limits: [
      { kind: "weekly_scoped", percent: 40, resets_at: "1798000000", scope: { model: { display_name: "Opus 5 (1M context)" } } },
      { kind: "weekly_scoped", percent: 41, scope: { model: { display_name: "Opus 5 (1M context)" } } },
      { kind: "weekly_scoped", percent: -1, scope: { model: { id: "broken" } } },
    ],
  });
  assert.deepEqual(limits, [
    { label: "Session (5-hour)", percent: 0.22, resetsAt: "2026-12-21T21:10:00.000Z" },
    { label: "Weekly (7-day)", percent: 0.125, resetsAt: "2026-12-28T06:00:00.000Z" },
    // "1M" must not read as a one-minute window; a repeat of model+kind is dropped.
    { label: "Opus 5 (1M context) Weekly", percent: 0.4, resetsAt: new Date(1798000000 * 1000).toISOString() },
  ]);
  assert.equal(utilization(0.6), 0.006, "0.6 is 0.6%, not 60%");
  assert.equal(utilization(250), 1);
  assert.equal(utilization("n/a"), undefined);
});

test("MiniMax: the general row's windows, status outranking a stale percentage", () => {
  const now = Date.parse("2026-12-22T00:00:00Z");
  const limits = parseMiniMaxRemains(
    {
      model_remains: [
        { model_name: "video-01", current_interval_remaining_percent: 0 },
        {
          model_name: "general",
          current_interval_remaining_percent: 64,
          end_time: Date.parse("2026-12-22T03:00:00Z"),
          current_weekly_remaining_percent: 90,
          current_weekly_status: 2,
          weekly_remains_time: 3_600_000,
        },
      ],
    },
    now,
  );
  assert.deepEqual(limits, [
    { label: "Session (5-hour)", percent: 0.36, resetsAt: "2026-12-22T03:00:00.000Z" },
    { label: "Weekly (7-day)", percent: 1, resetsAt: "2026-12-22T01:00:00.000Z" },
  ]);
});

test("MiniMax: without a general row the first coding row stands; a model outside the plan never does", () => {
  const outside = {
    model_name: "MiniMax-M3",
    current_interval_total_count: 0,
    current_weekly_total_count: 0,
    current_interval_status: 3,
    current_weekly_status: 3,
  };
  const limits = parseMiniMaxRemains({
    model_remains: [outside, { model_name: "image-01" }, { model_name: "MiniMax-M2", current_interval_remaining_percent: 50, current_weekly_status: 3 }],
  });
  assert.deepEqual(limits, [{ label: "Session (5-hour)", percent: 0.5 }], "an unlimited weekly window has nothing to fill");
  assert.throws(() => parseMiniMaxRemains({ model_remains: [outside] }), LimitsError);
  assert.throws(() => parseMiniMaxRemains({}), /no Token Plan quotas/);
});

test("Codex: wham/usage windows labelled as upstream labels them, plan capitalised", () => {
  // The shape of the live 2026-12-22 answer for a Free account (ids removed).
  const parsed = parseCodexUsage({
    plan_type: "free",
    rate_limit: {
      allowed: true,
      primary_window: { used_percent: 3, limit_window_seconds: 2592000, reset_after_seconds: 986862, reset_at: 1798867834 },
      secondary_window: null,
    },
  });
  assert.deepEqual(parsed, { plan: "Free", limits: [{ label: "720h window", percent: 0.03, resetsAt: "2027-01-02T05:30:34.000Z" }] });
  assert.equal(windowLabel(10080), "Weekly (7-day)");
  assert.equal(windowLabel(300), "5h window");
  assert.equal(windowLabel(45), "45m window");
  assert.deepEqual(parseCodexUsage({ rate_limit: {} }).limits, []);
});
