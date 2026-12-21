import test from "node:test";
import assert from "node:assert/strict";
import { COLLECTORS, collectUsage, renderUsage, resetIn, toJcodeJson, type ProviderUsage } from "./index.js";

const NOW = Date.parse("2026-12-22T00:00:00Z");
const claude: ProviderUsage = {
  id: "claude",
  name: "Anthropic (Claude)",
  plan: "Pro",
  limits: [
    { label: "Session (5-hour)", percent: 0.224, resetsAt: "2026-12-22T02:10:00Z" },
    { label: "Weekly (7-day)", percent: 0.12, resetsAt: "2026-12-28T06:00:00Z" },
  ],
  fetchedAt: "2026-12-21T23:58:00.000Z",
  stale: false,
};
const minimax: ProviderUsage = { id: "minimax", name: "MiniMax", limits: [], stale: true, status: "Offline", help: "Couldn't reach the MiniMax API." };

/**
 * The desktop's `usage_provider_matches` (apps/desktop/crates/jcode-desktop-harness/src/accounts.rs)
 * for the catalogue ids `freecode auth status --json` reports. A name no
 * account matches is dropped there without a word.
 */
function desktopMatches(accountId: string, providerName: string): boolean {
  const name = providerName.toLowerCase();
  if (accountId === "openai") return name.startsWith("openai (chatgpt)") || name.startsWith("openai - ");
  const id = accountId.replace(/[-_]/g, " ");
  return name === id || name.startsWith(`${id} `);
}

test("--json is jcode's shape: percent ×100, reset_in, plan, and why a stale one has nothing", () => {
  const out = JSON.parse(toJcodeJson([claude, minimax], NOW));
  assert.deepEqual(out.providers[0], {
    provider_name: "Anthropic (Claude)",
    limits: [
      { name: "Session (5-hour)", usage_percent: 22.4, reset_in: "2h 10m" },
      { name: "Weekly (7-day)", usage_percent: 12, reset_in: "6d 6h" },
    ],
    extra_info: [["Plan", "Pro"], ["Checked", "2026-12-21T23:58:00.000Z"]],
  });
  assert.deepEqual(out.providers[1], { provider_name: "MiniMax", limits: [], extra_info: [], error: "Offline: Couldn't reach the MiniMax API." });
});

test("every collector's name matches its account in the desktop", () => {
  const names = { anthropic: "Anthropic (Claude)", openai: "OpenAI (ChatGPT)", minimax: "MiniMax" };
  for (const [account, name] of Object.entries(names)) assert.ok(desktopMatches(account, name), `${account} ← ${name}`);
  assert.deepEqual(Object.keys(COLLECTORS).sort(), ["claude", "codex", "minimax"], "a new collector needs its name checked here");
});

test("reset_in is jcode's two-unit form, rounded down", () => {
  assert.equal(resetIn("2026-12-22T00:35:00Z", NOW), "35m");
  assert.equal(resetIn("2026-12-22T01:39:00Z", NOW), "1h 39m");
  assert.equal(resetIn("2026-12-22T03:00:00Z", NOW), "3h");
  assert.equal(resetIn("2026-12-23T13:59:00Z", NOW), "1d 13h");
  assert.equal(resetIn("2026-12-26T00:00:00Z", NOW), "4d");
  assert.equal(resetIn("2026-12-21T00:00:00Z", NOW), "0m");
  assert.equal(resetIn(undefined, NOW), undefined);
});

test("an unknown provider is refused by name; a collector that throws does not hide the others", async () => {
  await assert.rejects(collectUsage({ providers: ["nope"] }), /unknown provider\(s\): nope/);
  const saved = { ...COLLECTORS };
  try {
    COLLECTORS.claude = async () => claude;
    COLLECTORS.minimax = async () => Promise.reject(new Error("boom"));
    COLLECTORS.codex = async () => null;
    const usage = await collectUsage();
    assert.deepEqual(usage.map((u) => [u.id, u.stale]), [["claude", false], ["minimax", true]], "not signed in (null) is omitted");
    assert.equal(usage[1].help, "boom");
  } finally {
    Object.assign(COLLECTORS, saved);
  }
});

test("plain output names what is stale and why", () => {
  const text = renderUsage([claude, minimax], NOW);
  assert.match(text, /Anthropic \(Claude\) · Pro\n  Session \(5-hour\) +22%  resets in 2h 10m/);
  assert.match(text, /MiniMax  \(stale\)\n  no limits yet\n  Offline: Couldn't reach the MiniMax API\./);
  assert.match(renderUsage([], NOW), /No subscription signed in/);
});
