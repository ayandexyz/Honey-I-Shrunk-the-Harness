# FreeCode Roadmap

Features and redesigns that are **not built and not debt** — each needs a spec
(or at least a decision) before code. Grows over time; that is fine. Bugs and
dead code live in `TODO.md`; recorded design decisions live in
`docs/DECISIONS.md`. Things ship from here as minors after 1.0.


## Provider usage limits (added 2026-12-22)

Plan of record: `docs/specs/2026-12-22-provider-usage-limits.md`. A TypeScript
port of Omarchy's agents-panel collectors (MIT, `vendor/omarchy-agents`), so
every frontend can show each subscription's 5-hour and weekly windows.

- [x] **Phase 0** Spec, upstream snapshot at `b138f8af`, `scripts/vendor-omarchy-agents.sh`.
- [x] **Phase 1** `usage-limits/` for Claude, MiniMax, Codex; cache; `freecode usage [--json]` + IPC `usage.limits`. *Matches Omarchy exactly on this machine.*
- [x] **Phase 2** Desktop: `accounts::fetch()` merges `usage --json`, lighting the existing footer meters. *Live paint waits on a core release with `usage`.*
- [ ] **Phase 3** The other subscription providers, one at a time.
- [ ] **Phase 4** TUI: a limits segment in the status row under the input.

## Self-improvement (added 2026-12-06)

Plan of record: `docs/specs/2026-12-06-self-improvement-roadmap.md` (milestones,
exit criteria, invariants). Prior art: `docs/specs/2026-12-06-self-improvement-prior-art.md`.

- [ ] **M0** Land `eval improve` v1 — infra-trial retry, early stage stop, auth-aware cost label, sleep inhibitor. *Code built 2026-12-06; rerun pending.*
- [ ] **M1** Proposer reads transcripts (agent over a workdir), per-candidate manifest.
- [ ] **M2** Harder, growing eval set from real-session failures; regression set.
- [ ] **M3** Itemized prompt playbook, delta edits, per-bullet history.
- [ ] **M4** Candidate archive, per-case frontier, staged evaluation.
- [ ] **M5** Tool descriptions, skills/memory, loop settings as levers; adherence metrics.
- [ ] **M6** Source-code self-edits inside `night`'s sandbox (entry criterion in the spec).

## Extensibility

What a user can extend without editing FreeCode's source. Covered today: MCP servers,
skills (incl. `~/.claude/plugins` scope), permission rules via `.freecode/settings.json`,
and `CLAUDE.md`/`AGENTS.md` instructions. Ranked by value per line of work.


- [ ] **7. MCP server (expose)** — serve FreeCode's tools *as* an MCP server. The client
      side is done. Already listed as deferred in `CLAUDE.md`.
- [ ] **8. Deferred MCP tools + tool search** (added 2026-11-15) — every connected MCP
      tool's full schema goes into every request (`mcp/convert-tool.ts` →
      `registerMcpTool` → `getToolDefs()`), so a user with a big server pays for it on
      each call whether the task needs it or not. **Not built yet because it does not
      pay here:** measured 2026-11-15 with `apps/core/scripts/measure-mcp-tools.ts`
      (branch `feat/mcp-tool-search`), this machine's MCP overhead is 7 tools ≈1.3K
      tokens (1% of 128K) against ≈6.6K for the 21 built-ins — below Claude Code's
      auto threshold (MCP > 10% of the window), so its auto mode would not defer
      either. It matters for other users: GitHub's server alone is ≈26K (35 tools).
      Every surveyed agent except opencode defers MCP behind a search (Claude Code, Codex,
      jcode, pi, grok-build); the design to copy is **jcode's `McpToolsMode::Auto`**
      (`jcode-base/src/config.rs`, `agent/turn_execution.rs`), the only multi-provider one:
      - **Native deferral** where the API has it — Anthropic `defer_loading` +
        `tool_reference` (Claude Code: off for Haiku and for non-first-party base URLs),
        OpenAI Responses `tool_search` (Codex, gated on `supports_search_tool`). Check first
        that the AI SDK passes these through.
      - **Everywhere else, fixed `mcp_search` + `mcp_call` tools**, so the tool list never
        changes and the RC8 cache prefix only grows. Pi instead adds found tools to the
        declared list and eats one cache miss per discovery; that is wrong for RC8.
      - **Announce** server/tool names as an appended `synthetic: "context"` message
        (`agent/context-inject.ts`), never the system param — Claude Code's
        `deferred_tools_delta`, Codex's world-state diffs, jcode's late-tool announcement.
        Also fixes servers that connect after turn 1 without rebuilding the list.
      - **Ranker**: `memory/bm25.ts` plus identifier splitting on `__`/`_`/`-`/camelCase
        (grok `session/tool_index.rs`, Claude Code `ToolSearchTool.ts`) and pi's naive
        stemming (`extensions/tool-search/tool.ts`); ~8 results.
      - **Per-server exposure** like pi's `direct`/`deferred`/`hidden` + per-tool globs
        (`coding-agent/docs/mcp.md`), so a small hot server stays direct.
      - **Permissions on the real name**: `mcp_call` must evaluate rules, `readOnlyHint` and
        `isDestructive` against `mcp__server__tool`, never against `mcp_call`.
      - **Gate**: auto, on only when MCP schemas exceed ~10% of the model's window
        (Claude Code's default); flip any default only after `eval ab`.
      Out of scope: code mode (opencode's interpreter, pi's worker) — pays off for long
      chains of MCP calls, not FreeCode's main use.

## Subagent permission profiles (added 2026-09-08)

User-defined subagents (Extensibility item 3) shipped without these: a definition restricts a subagent with its mode (explore/build) plus a tool allowlist, not a capability profile — and §5's agent envelope now bounds path and network reach. The dead-code half (`PROFILES`, `PermissionChecker`, duplicate `PermissionProfile` interface) has been deleted (2026-10-17).


**Status:** resolved. Item 3 shipped a per-definition tool allowlist (spec `2026-09-27-agent-control-and-definitions.md` §2.4), §5's capability envelope bounds a writable subagent's path and network reach, and the §5.5 sandbox (2026-10-17) jails a granted `shell` to the envelope's write roots with `--unshare-net` when `network: false`. One bound stays out of reach and is recorded in spec §5.6: a **granted** MCP tool runs in FreeCode's own process, which no mount namespace covers, so it can still reach its server's network — a grant is the explicit exception, and constraining that needs per-tool capability metadata or a separate process.

The dead half is gone: `permission/profiles.ts` (its `PROFILES`,
`PermissionChecker`, `TOOL_PERMISSIONS` map and duplicate `PermissionProfile`),
the unreachable `OrchestratorOptions.permissionProfile` branch and
`ToolContext.permissionProfile` were deleted (2026-10-17). Operations now come
from each tool's own `permissions.operations`; there is no second map to keep in
sync.

Subagents are **not** unsandboxed, which is the part that is easy to overstate:
`executeSubagent` maps `defaultReadOnly` to `agentMode: "explore"`
(`agent/subagent.ts`), and explore hard-denies mutating tools
(`modeEnforcement`), filters them out of the tool list entirely
(`tools/defs-cache.ts:59-71`), and never prompts (`modeAllowsAsk`). So
explorer/reviewer/summarizer/verifier are genuinely confined.

The real gap is that **mode is binary**. There is nothing between explore and
build, so a subagent that is allowed to write at all runs with the exact
authority of its parent: no path scoping and no network restriction. A definition's
`tools:` allowlist can now narrow which tools it has, but not where they reach.
Two guard rails now stand in for the missing sandbox — `MAX_AGENT_DEPTH`
(`agent/registry/`) bounds the spawn tree, and `agent(readOnly)` defaults true
so the common case (analysis, search, review) is confined to `explore` and
cannot mutate anything. Neither is a substitute for per-agent capabilities: a
`readOnly: false` subagent under a `danger` parent has the whole toolbox and
nothing scopes it to the files it was asked about.

Tool registration and target extraction are now the single source of the
capability answer (`tools/tool.types.ts` + `permission/rules.ts`), which the
envelope evaluates — nothing sits beside `permission/rules.ts` +
`mode-policy.ts` any more. The sandbox is now implemented in
`apps/core/src/sandbox/`; future work is limited to separately designed
capability metadata or process isolation for explicitly granted in-process MCP
tools.

## Memory: knowledge-graph roadmap (docs audit 2026-08-23)

- [ ] **Learning from archived sessions.** Extraction reads live transcripts;
      consolidation merges saved memories but does not mine old transcripts.
      Backfill remains separate from the shipped consolidation pass (see below).
- [ ] **Bi-temporal validity** — valid-time vs transaction-time, so "the host ran
      Apache until March" is expressible instead of only replaceable. Entries carry
      `createdAt`/`updatedAt` (transaction time) only.
- [ ] **Learned procedural memory** — skills and `.freecode/commands/` are real
      procedural memory, but hand-authored. Nothing distills a successful sequence
      into a reusable procedure with preconditions.
- [ ] **ANN index for vectors** — `cosineTopK` scans every vector
      (`vector-store.ts:199`). Exact and correct for hundreds; this is the ceiling.
- [ ] **Tuning values are guesses** — cap 3, interval 8, 200-char minimum, seed
      threshold 0.4, decay 0.7. Chosen to bound cost, not derived from data.

## Memory: consolidation roadmap (prior-art review 2026-08-23)

From reviewing `codex`, `jcode`, `mem0`, and `agentmemory` against
`docs/specs/2026-08-23-memory-consolidation.md` (amended same day,
D12–D14). These are actionable independently of that spec's phases.

- **Progressive disclosure instead of a byte cap.** codex's always-loaded
  artifact is a navigational index (`memory_summary.md`) with bodies fetched on
  demand through a read-only memory-fs MCP server (`codex-rs/memories/mcp/`), so
  a long memory is never truncated, only not-yet-read. Strictly better than the
  spec's D2 byte cap, but it is a read-path redesign touching the MCP surface
  and prompt caching.
- **Backfill the rollout archive.** ~390 session directories under
  `~/.freecode/rollout/sessions/` have never been mined; extraction only ever
  reads the live transcript, and the spec's end-of-session flush (D4) does not
  go back for them. codex's answer is a bounded, leased, parallel Phase 1 at
  startup.

## Memory graph explorer (moved out of the memory-efficiency spec, 2026-09-25)

Presentation only: none of this changes what is injected or what it costs.
Measured state at audit: 79 nodes, 6 disconnected components (27/16/16/11/6/3),
68 of 75 edges are cluster memberships.

- [ ] **Layout.** Repulsion `-180`, link distance `60`, strength `0.5`, and
      `forceCenter` only translates, so components drift apart. Add gentle
      `forceX`/`forceY` attraction and size-aware component packing; make link
      distance intentional per edge type, or delete the comment claiming
      weight-dependent distance (it is not implemented).
- [ ] **Real fit-to-view.** `fitToView()` recentres and reheats but never fits
      bounds. Fit after settling and on reset, accounting for the detail
      panel; handle resize without restarting the layout.
- [ ] **Navigation.** One/two-hop local view of a selected memory, node/edge
      filters, labels by zoom/hover/selection, cluster hubs hidden by default
      with an inspect toggle, keyboard focus states.
- [ ] **Honest search labels.** Explorer search bypasses the judge, session
      carry, episode decay, and the byte budget; label results "retrieval
      candidates", not "what was injected".
- [ ] **Injection inspector.** Show a recorded request's candidates, judge
      outcome, rendered subset, and budget drops, read from recorded state
      only (opening the page must never trigger a paid judge call).

Ships via `graph-ui.tar.gz` + `freecode memory ui-install`; a source-only
change does not reach installed binaries.

## Long-running sessions (OpenHands comparison — 2026-09-01)

Found while reading the `OpenHands/OpenHands` Agent Canvas frontend (`ca4024e3a`)
for what makes its long-running sessions survivable.

### Unattended mode (no longer blocking — `freecode night` shipped around both)

`docs/specs/2026-09-28-overnight-runs.md` is built (Phases 0–5, 2026-09-28) and
answered both items for night runs without building them as written: per-iteration
turn/time caps plus reset-on-failure bound a stuck loop (an iteration that stalls
fails as `turn_cap` / `stuck` / `timeout`, distinct from `provider`/`auth`), and the
permission envelope decides asks instead of parking them. The items below remain
open only for a *general* unattended mode outside `freecode night` — e.g. a
headless `freecode run` that should stop itself or park a prompt.

- [ ] **No configuration in which a stuck loop stops itself.**
      `effect/loop-health.ts` declares `LoopAction { continue | warn | stop }`
      and returns `warn` from all four detectors (`:38`, `:44`, `:53`, `:62`);
      `stop` is never produced. The only hard stop is `maxIterations`, which is
      `?? Infinity` outside headless (`agent/loop.ts:403`). Correct for attended
      use — see `specs/2026-08-26-trajectory-redirection.md` §1 for why eager
      `stop` was the wrong answer — but an unattended run needs a finite ceiling
      and a `stuck` terminal state distinct from `error`, so a report can say
      "stopped making progress" rather than "crashed". Do **not** copy Canvas's
      own `use-agent-state.ts:31`, which maps `STUCK → ERROR` and loses exactly
      that distinction.

- [ ] **Permission prompts cannot park.** In-band and synchronous, so an
      unattended run that hits one fails rather than waiting. OpenHands models
      this as a durable `waiting_for_confirmation` conversation status plus a
      REST endpoint to answer it later.

### Reconnect hygiene (wanted once replay is rollout-backed)

- [ ] **Replay dedupe must also suppress non-idempotent side effects**, not just
      duplicate rendering. OpenHands issue #1656 was replayed events re-firing
      error banners and cache invalidations
      (`conversation-websocket-context.tsx:553`). FreeCode inherits this hazard
      the moment replay can return events the client already processed.

- [ ] **SSE client needs capped-exponential backoff and a handshake watchdog.**
      Theirs is 1s → 2s → 4s capped at 30s with an abort for sockets stuck in
      `CONNECTING` (`use-websocket.ts:19`, `:61`). The TUI's
      `[250, 1_000, 3_000]`-then-give-up budget (`apps/tui/src/ipc/client.ts:87`)
      is right for a local child process but wrong for a network client.

## Speed and cost experiments (from the 2026-10-11/12 docs)

Sources: `docs/2026-10-11-performance-recommendations.md` (latency, TUI, web app)
and `docs/2026-10-12-token-and-cost-efficiency.md` (tokens, cost). Each item is
an experiment: measure first, keep it only if the measurement and the quality
check both hold. The two bugs those docs found are in `TODO.md`.

### Measurement first (blocks everything below)

- [ ] **Closed loop via `freecode night`.** Objective taken from this list,
      `--verify` running the harness or `eval ab`, `--max-usd` as the limit. Only
      possible once the harness exists.

### TUI and web app

- [ ] **Web app: memoize unchanged messages and follow output only near the
      bottom.** Perf doc §4.

### Core latency

- [ ] **History cache.** `readEntries` (`session/store.ts:512`) reads and parses
      the whole `messages.jsonl` on every send. Measure first; a validated cache
      in the store, invalidated on compaction/navigate/rewind/import. Perf doc §5.
- [ ] **Checkpoint capture profiling.** Size checks `stat` untracked files one at
      a time (`checkpoint/shadow-git.ts:168`) before every turn. Split the
      capture timing before changing anything. Perf doc §6.

### Cost

- [ ] **Split root `CLAUDE.md`** (75,962 bytes, sent in full on every session)
      into a short guide plus topic docs, and check that the right topic doc
      still gets read. Changes what the model sees → `eval ab`. Cost doc §5.
- [ ] **Model/effort per operation** (extraction, compaction, verifier), only
      after accounting is complete. Cost doc §8.
- [ ] **Compaction tuning.** `FREECODE_COMPACT_TARGET_TOKENS` is allowed in a
      case's `env` but not in `eval ab`'s allowlist. Cost doc §9.
