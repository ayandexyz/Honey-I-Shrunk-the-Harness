# Provider usage limits (`freecode usage`)

**Status:** spec, 2026-12-22. Phases 0–2 built 2026-12-22 (§4 snapshot +
refresh script; §5 collectors, cache, CLI, IPC; §6 desktop wiring). Branch
`feat/usage-limits`.

Show each provider subscription's live limits (the 5-hour session and the
weekly window, with time to reset) in every frontend, starting with the
desktop app's footer. The logic is a TypeScript port of Omarchy's agents panel
collectors (MIT), kept in step with that upstream the way `vendor/jcode` is.

## 1. Why

- The desktop app already draws quota meters: `panel_usage.rs` ("context and
  credential quota meters for the session footer") and the quota tooltip on
  the composer's method pill, both fed by `accounts::UsageReport`. They are
  dark because jcode filled them from `jcode usage --json`, and freecode has
  no such command (`apps/desktop/MIGRATION_JCODE_CLI.md`: "needed to restore
  quota bars"; `accounts::fetch()` says so in a comment).
- Core's `usage.get` is freecode's own daily token totals
  (`readDailyUsage`), not a provider's limits.
- Omarchy already solved the hard part: which endpoint each provider answers,
  which credential to send, how to read the answer, and what to show when it
  fails. Re-deriving that per provider would be slower and worse.

## 2. Prior art: Omarchy's agents panel

`github.com/omacom/omarchy`, branch `quattro`, MIT. One bar panel for every AI
subscription on the machine:

- `bin/omarchy-agent-usage-<agent>`: one standalone Python collector per
  provider (22 plus `local`), each printing one display-ready JSON record:
  `limits[]` (`label`, `percent` 0–1, `resetsAt`), plan/account, staleness,
  help text when signed out, plus local transcript stats.
- `shell/plugins/agents/collectors.py` (~3.9K lines): shared plumbing: HTTP
  with typed errors, a per-credential last-good limits cache (a failed check
  keeps the last windows, marked stale), transcript and opencode-DB scans.
- `bin/omarchy-agent-usage-update` writes the records to
  `~/.local/state/omarchy/agents/usage/`; the QML panel only reads them.

That split (collect → record → display) is the shape we keep. What we do not
keep: QML, Python (needs 3.11+ for `tomllib`, `fcntl` is POSIX-only, expects
`$OMARCHY_PATH`; the desktop ships core as a self-contained bun binary with no
Python), and Omarchy's account switching, local-model control and
cross-device sync.

## 3. Design

### 3.1 Core module: `apps/core/src/usage-limits/`

- `types.ts`: the record, close to Omarchy's so a re-port maps field for field:

  ```ts
  interface UsageLimitWindow { label: string; percent: number /* 0–1 */; resetsAt?: string /* ISO */ }
  interface ProviderUsage {
    id: string;              // "claude" | "minimax" | "codex" | …
    name: string;            // "Anthropic (Claude)"
    plan?: string;           // "Max 20x", "Token Plan Plus"
    limits: UsageLimitWindow[];
    fetchedAt?: string;      // when `limits` were last good
    stale: boolean;          // this check failed; `limits` are the last good ones
    status?: string;         // short, user-facing: "Sign-in required"
    help?: string;           // what to do about it
  }
  ```
- One file per provider (`claude.ts`, `minimax.ts`, `codex.ts`, …), each a
  pure `parse(response) → ProviderUsage` plus a thin `fetch`, so a port is
  testable against recorded upstream fixtures without a network.
- `cache.ts`: last good limits per credential under
  `~/.freecode/usage-limits/`, so a failed check shows the last windows
  marked stale instead of dropping them (Omarchy's `LimitsCache`).
- `index.ts`: `collectUsage({ providers?, force? })` runs the enabled
  collectors in parallel, each with a timeout, and never throws.

### 3.2 Credentials

FreeCode's own first, then what other tools on the machine saved, as Omarchy
does:

| provider | freecode's own | fallbacks (Omarchy's order) |
|---|---|---|
| claude | Anthropic OAuth (`providers/auth-store.ts`) | Claude Code's `~/.claude/.credentials.json` |
| minimax | `MINIMAX_API_KEY`, then `providers.minimax*` in config | `mmx` CLI (`~/.mmx/config.json`), opencode/pi `auth.json` |
| codex | OpenAI OAuth (`providers/openai-oauth.ts`) | none (§9 Q1) |

**Claude is read-only.** A usage check never imports a login or refreshes a
token: `getAnthropicAccessToken()` would import Claude Code's login into
`~/.freecode/auth.json` and refresh it, and Anthropic rotates refresh tokens,
so a background poll could sign Claude Code out. Upstream holds the same line
("only the Claude Code CLI can mint one"). The first unexpired token is used;
none → the last good limits, stale, "Limits paused". Codex may refresh: the
token is FreeCode's own and never Codex's.

A credential is only ever **read** and sent to its own provider's endpoint.
Nothing is written to another tool's files, and no token is logged or put in
a record.

### 3.3 Surfaces

- **CLI** `freecode usage [--json] [provider..]`: plain lines for a person;
  `--json` prints jcode's shape, which the desktop already parses
  (`accounts::merge_usage`):
  `{"providers":[{"provider_name","limits":[{"name","usage_percent" /* 0–100 */,"reset_in" /* "2h" */}],"extra_info":[[k,v]],"error"?}]}`.
  The mapping (percent ×100, `resetsAt` → `reset_in`) lives in one function.
- **IPC** `usage.limits` → `ProviderUsage[]`, declared in
  `packages/shared/src/ipc/protocol.ts`, for the TUI and later frontends.
  `usage.get` stays as it is.

## 4. Tracking upstream

Same convention as `vendor/jcode` (`vendor/README.md`):

- `vendor/omarchy-agents/`: upstream files **byte for byte** at one commit:
  every `bin/omarchy-agent-usage-*`, `shell/plugins/agents/collectors.py` and
  its `README.md`, upstream's `LICENSE`, and `REV`. Never edited; it is the
  reference a port is checked against, not code anything runs.
- Every port names the upstream file and commit it matches on one line:
  `// Ported from omacom/omarchy@<rev>: bin/omarchy-agent-usage-minimax`.
- `bash scripts/vendor-omarchy-agents.sh /path/to/omarchy` refreshes the
  snapshot, prints which upstream collectors changed since the old `REV`, and
  lists the ports whose header names an older commit. A refresh is then:
  read the upstream diff for that collector, re-port what changed, bump the
  header. A sparse clone of the four paths is enough (the script says how).

## 5. Phase 1 providers

- **Claude**: `GET https://api.anthropic.com/api/oauth/usage` with the OAuth
  bearer token and `anthropic-beta: oauth-2025-04-20`; windows `five_hour`
  and `seven_day` (Claude Code's "Current week (all models)"); a model-scoped
  week (`seven_day_*`) is extra info, not a window of its own.
- **MiniMax**: `{base}/v1/token_plan/remains` with the API key, `base` per
  region (`api.minimax.io`, `api.minimaxi.com`); the general model's
  `remains_time` / `end_time` and their weekly counterparts give the two
  windows.
- **Codex**: `GET https://chatgpt.com/backend-api/wham/usage` with
  FreeCode's own ChatGPT login (bearer, `chatgpt-account-id`, `originator`);
  `rate_limit.primary_window` / `secondary_window` (`used_percent`,
  `limit_window_seconds`, `reset_at`), labelled as upstream labels
  app-server windows. Upstream spawns `codex app-server` instead (§9 Q1).

**Phase 1 result (2026-12-22, this machine):** run within the same minute as
`omarchy-agent-usage-update --force`, every window agreed exactly: Claude 5h
43% → 21:10:00Z and week 15% → 12-28 06:00Z; MiniMax 5h 36% → 21:10:54.135Z
and week 62% → 12-26 12:24:15.627Z; ChatGPT 720h 3% → 01-02 05:30:34Z. Not
ported yet: opencode's database as a MiniMax key source (its `auth.json` is
read), model-scoped Codex buckets (`additional_rate_limits` was null here).

## 6. Frontends

- **Desktop**: `accounts::fetch()` also runs `freecode usage --json` and
  merges it with the existing parser; the footer meters and pill tooltip come
  back with no new UI. Read `docs/specs/2026-10-26-jcode-sdk-shim-contract.md`
  before touching `apps/desktop`. `reset_in` is jcode's two-unit form ("1h
  39m", "1d 13h", rounded down), as the desktop's own footer tests show it.
- **TUI** (later): one compact segment in the status row under the input
  (`context-status.ts`), e.g. `claude 5h 22% · wk 12%`, from `usage.limits`.

## 7. Phases

| Phase | What | Exit |
|---|---|---|
| 0 | This spec, `vendor/omarchy-agents` at `b138f8af`, the refresh script | ✅ 2026-12-22 |
| 1 | `usage-limits/` for Claude, MiniMax, Codex; cache; CLI + IPC | ✅ 2026-12-22: agrees exactly with Omarchy at the same minute (§5); 23 tests |
| 2 | Desktop wiring | ✅ code 2026-12-22: `accounts::fetch()` merges `freecode usage --json`; `merge_usage`, `usage_provider_matches`, `BankedReset::parse` no longer test-only; a harness test feeds it core's exact output on freecode's catalogue ids. **Live paint not yet seen**: the desktop finds `freecode` next to its binary or on PATH, and the installed 0.51.0 has no `usage` (it exits 1 without a TTY, so the footer keeps auth rows only, as designed). Seen once a core with this branch ships |
| 3 | Other subscription providers, one at a time, by demand | each against its upstream fixture |
| 4 | TUI segment | — |

## 8. Non-goals

QML or Omarchy's panel UI; local models (ollama/llama.cpp control); account
switching; cross-device sync; local transcript token stats (possible later:
freecode already folds its own rollout logs).

## 9. Open questions

1. ~~**Codex source.**~~ **Answered 2026-12-22:** `wham/usage` answers
   FreeCode's own ChatGPT login with the windows upstream's app-server gives
   (3% of 720h, same reset to the second). No app-server fallback: a user
   with Codex but no FreeCode login runs `freecode auth login openai`.
2. **Anthropic OAuth.** Reading the usage endpoint with the subscription
   token is the same token use the OAuth provider already does; the ToS note
   in `2026-09-05-anthropic-oauth-provider.md` §0.1 applies unchanged.
3. **Other tools' credentials.** Reading Claude Code's, `mmx`'s or opencode's
   saved keys is what makes this work with zero setup; make it a setting
   (on by default, `FREECODE_USAGE_FOREIGN_CREDENTIALS=0` off)?
4. **Refresh cadence.** Omarchy refreshes every 15 min. The desktop polls
   `accounts::fetch()` on its own timer; the cache keeps a poll cheap, so
   the CLI only hits a provider when its cached limits are older than ~5 min
   (`--force` to skip).

## 10. Licence

Omarchy is MIT (© David Heinemeier Hansson). `vendor/omarchy-agents/LICENSE`
ships with the snapshot, and each ported file's header line names its
upstream source, which keeps the notice with the derived code.
