import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { collectClaude, findClaudeLogins } from "./claude.js";
import { GLOBAL_BASE, probeMiniMax } from "./minimax.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "usage-creds-"));
const write = (file: string, v: unknown) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, JSON.stringify(v)));
const NOW = Date.parse("2026-12-22T00:00:00Z");

test("Claude: a live Claude Code token is used, read-only, when FreeCode's own has lapsed", () => {
  const d = dir();
  const authFile = path.join(d, "auth.json");
  const claudeCodeFile = path.join(d, ".credentials.json");
  write(authFile, { anthropic: { type: "oauth", access_token: "old", refresh_token: "r", expires_at: NOW - 1, scopes: [] } });
  write(claudeCodeFile, { claudeAiOauth: { accessToken: "cc", refreshToken: "r2", expiresAt: NOW + 3_600_000, subscriptionType: "max", rateLimitTier: "default_claude_max_20x" } });
  write(path.join(d, ".claude.json"), { oauthAccount: { accountUuid: "u-1" } });
  const before = [fs.readFileSync(authFile, "utf-8"), fs.readFileSync(claudeCodeFile, "utf-8")];

  const logins = findClaudeLogins({ now: NOW, authFile, claudeCodeFile, claudeJson: path.join(d, ".claude.json") });
  assert.deepEqual(logins, [{ account: "freecode" }, { account: "claude-code:u-1", token: "cc", plan: "Max 20x" }]);
  assert.deepEqual([fs.readFileSync(authFile, "utf-8"), fs.readFileSync(claudeCodeFile, "utf-8")], before, "neither login file is written");
});

test("Claude: every login lapsed → last good limits, stale, without a request", async () => {
  let requests = 0;
  const usage = await collectClaude({
    force: false,
    dir: dir(),
    logins: [{ account: "freecode" }],
    fetchImpl: (async () => (requests++, new Response("{}"))) as typeof fetch,
  });
  assert.equal(requests, 0);
  assert.deepEqual([usage?.stale, usage?.status], [true, "Limits paused"]);
  assert.equal(await collectClaude({ force: false, dir: dir(), logins: [] }), null, "not signed in anywhere: not shown");
});

test("MiniMax: a key is never sent over plain HTTP to a non-loopback host", async () => {
  let sent = false;
  const fetchImpl = (async () => ((sent = true), new Response("{}"))) as typeof fetch;
  await assert.rejects(probeMiniMax({ key: "k", base: "http://minimax.example" }, fetchImpl), /must use HTTPS/);
  assert.equal(sent, false);
});

test("MiniMax: a bad-key base_resp code reads as a sign-in problem", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({ base_resp: { status_code: 1004, status_msg: "auth" } }))) as typeof fetch;
  await assert.rejects(probeMiniMax({ key: "k", base: GLOBAL_BASE }, fetchImpl), (e: Error & { status?: string }) => e.status === "Sign-in required");
});
