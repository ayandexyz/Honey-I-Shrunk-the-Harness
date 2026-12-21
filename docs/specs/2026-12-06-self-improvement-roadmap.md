# Self-improvement roadmap

> **Status:** Roadmap, 2026-12-06. Umbrella for every piece of FreeCode that
> changes FreeCode's own behaviour from evidence. Each milestone below gets its
> own spec (or a section in an existing one) before code.
> **Read first:** `2026-12-06-self-improvement-prior-art.md` (what other systems
> do and what they measured), `2026-12-06-self-improving-harness.md` (v1,
> built on `feat/self-improving-harness`).
> **Supersedes:** `2026-08-08-continual-harness-design.md` as the plan of
> record. Its idea (the agent writes notes, memories and skills for itself) is
> track C below, now behind the same eval gate as everything else. Its branch
> `feat/continual-harness` is unmerged; its measured win was mostly the
> memory-extraction bug fixed in `a829b8b8`.

## 1. Goal

FreeCode gets measurably better at the user's work over time, by itself, and
every change it keeps is one that **won on cases it was not tuned on** and that
**a person approved**.

"Best self-improving agent" here means, in order:

1. **Trustworthy:** no change is kept on a guess, an overfit, or infrastructure
   noise. A rejected change says why in terms a person agrees with.
2. **Effective:** each loop iteration has a real chance to find a win (enough
   failures to learn from, the right lever to pull).
3. **Cheap enough to run routinely:** prompt- and context-level search, not
   code search, until the gate has a track record (code search costs
   $7K–22K a run in the literature; prompt search costs tens of dollars).

## 2. Invariants (every milestone keeps these)

- **Measure, then keep.** Nothing reaches `system.md`, a tool description, a
  skill or memory through the loop without a recorded A/B in
  `evals/experiments.jsonl`.
- **The evaluator is out of reach.** The loop can never edit scorers, checkers
  (`immutable`), the split, the judge config, the model under test or the
  budget. When code edits arrive (M6) this becomes a read-only mount, as in AHE.
- **Held-out stays held out.** The proposer never sees held-out case ids,
  prompts, transcripts or scores. Changing the split means a new salt and a
  new baseline.
- **A person merges.** The loop writes candidates and a report; a human folds
  a winner in. Auto-merge is a non-goal until M5's exit criterion has held
  for a while, and even then only for track C (per-user) content.
- **Bounded spend.** `--max-usd` or `--max-trials` is required on every run.
- **Session privacy.** Evidence from real sessions stays local; rollout events
  stay body-free (OTLP rule). Transcript bodies are read from local session
  files only, never exported.

## 3. Where we are (2026-12-06)

| Piece | State |
|---|---|
| `eval ab` + ledger, 60 hand-run prompt experiments | built, trusted |
| `freecode eval improve` v1 (split, evidence digest, Opus proposer, static checks, two-stage acceptance, `--max-trials`) | built on `feat/self-improving-harness`, 65 unit tests |
| First live run (Haiku 5.5, 2 candidates, 525 trials) | no verdict: both inconclusive on 4/264 lost trials; proposal 2 promising (99 → 102, −5% tokens) |
| Memory extraction (per-user learning) | built, fixed `a829b8b8` (`memory-corrections` 11/15 → 15/15) |
| Eval suites | trajectory 33, coding 17, judged; Haiku fails 3 of 35 visible cases |

## 4. Tracks (what can improve)

| Track | Lever | Literature signal | Milestone |
|---|---|---|---|
| **A. System prompt** | `system.md` | weakest single lever (AHE†) but cheapest and safest | M1–M4 |
| **B. Tool descriptions** | per-tool description text | stronger than prompt (AHE tool-only 73.0 vs prompt-only 67.4†) | M5 |
| **C. Skills + memory** | skills, memory entries | strongest single lever (AHE memory-only 75.3†); Haiku-class gains largest on skills (+15.1 pp) | M5 |
| **D. Loop settings** | thresholds, gates, nudges (`FREECODE_*` that `eval ab` can flip) | the 60 hand experiments were mostly this | M5 |
| **E. Source code** | `apps/core` | DGM/SICA/AHE gains, highest cost and blast radius | M6 |

## 5. Milestones

Each has an exit criterion. A milestone is done when the criterion is met,
not when the code is written.

### M0 — Land v1 (branch `feat/self-improving-harness`)

**Done 2026-12-19.** Built 2026-12-06 (v1 spec §6 "M0"); exit met by run 3
(2026-12-06/07): every candidate decided, rule 1 kept, rules 2 and 3
rejected (`2026-12-06-trajectory-6`…`-10`, `2026-12-06-coding-5`…`-8`).

- Retry a trial lost to infrastructure once before a stage is inconclusive.
- Stop a stage as soon as it can no longer pass.
- Cost label respects auth mode (subscription calls are unpriced, not $0.11).
- `eval improve` holds a sleep inhibitor like `night` does.
- **Exit:** a rerun of run 1's setup reaches a verdict (kept-candidate or
  rejected) on every candidate. ~~Then merge to `main`.~~ Merge deferred:
  see §8 decision 2.

### M1 — Proposer reads transcripts, not a digest

Meta-Harness's ablation: full traces median 50.0 vs summaries 34.9.

**Closed 2026-12-22 (owner), exit not met.** Plan and record:
`2026-12-19-agentic-proposer.md`, all six phases built and run. The agentic
proposer is not better on these suites: on a frozen MiniMax baseline it
cited 8.0 failing/slow cases per attempt to the digest's 8.3 (both 100%
through the static checks) at 14× the cost, and in a live head-to-head on
MiniMax neither mode found a survivor. Its one near-miss (#3, rejected on
held-out cost +12%) failed its confirmation on the daily model, MiniMax-M4,
with two pass→fail flips. `--proposer-mode digest` stays the default; the
agent mode, workdir, manifests and `--compare-proposers` stay in the tree
for M4's staged evaluation and any later rerun. Found on the way: the
`--max-usd` confirmation bug (fixed 13a279d4), and that a one-turn-over
turn cap decided four of the week's flips, more than the prompt text did.

- Build a proposer workdir per run: baseline transcripts of failing **and**
  passing trials (search split only), each case's prompt + verify output,
  prior candidates' text + per-case scores, ledger entries, session pathology
  fold.
- The proposer is a FreeCode agent (explore mode, read-only tools) over that
  dir, ending in a structured `propose` output, instead of one model call.
- Each candidate carries a **manifest** (AHE): evidence, root cause, targeted
  cases, predicted fixes, at-risk cases. The report checks predictions
  against results — a record, not a gate (AHE's predictions were 34% precise).
- **Exit:** on a frozen set of run-1/2 baselines, the agentic proposer's
  candidates cite more distinct failing cases and pass §4.4 static checks at
  least as often as v1's; and one live run finds a winner or a better
  near-miss than proposal 2.

### M2 — Measure wasted effort, not only failures

**Done 2026-12-19** (exit criterion met, below). Realistic-scale fixtures
stay open as later work.

**Re-scoped 2026-12-07.** The first plan was "make Haiku fail 20–40% of
visible cases". Probing showed pass/fail on small sandboxes is saturated:
five cases copied from real-session failure patterns, and a harder
pixel-wordmark rename, passed 14/15 on Haiku 5.5, 15/15 on Opus 5.5 and
13/15 on gpt-5.6-luna (both misses one step over a 3-step limit). The real
sessions did not fail on outcome. They wandered: 30 reads for a one-word
rename, multi-hour runs that stalled, the user interrupting. So:

- ✅ **Real-session evidence is real** (`improve/sessions.ts`): skip
  fake-provider test sessions and trials that open with an eval case prompt.
  391 of 573 "real" sessions with signals were neither.
- ✅ **Harvested cases** (`evals/coding.jsonl`, 6 cases): kept as a
  must-not-break set, not as failure evidence.
- ✅ **Efficiency is a win** (v1 spec §6): a candidate passes search with net
  passes ≥ 0 and ≥ 10% fewer comparable-pair turns; held-out rejects turns
  up > 10%. The proposer is shown the 5 slowest passing cases with their
  longest trial's calls, and is told fewer turns counts.
- ✅ **Regression set** (auto-harness): a case a kept change newly fixed joins a
  must-not-regress list checked in stage 1 (`evals/regression.txt`,
  `improve/regression.ts`; built 2026-12-19, first entry from rule 1).
- **Realistic-scale fixtures** (a real-sized repo snapshot, the eval spec's
  unbuilt Tier 2 sandbox): where wandering can actually happen. Later.
- **Exit:** a run where at least one candidate reaches a decided verdict on
  turns, and a person agrees with its reasons. ✅ **Met 2026-12-19**: run 3's
  rule 2 ("one broader look, then stop") kept every pass but cut turns only
  5%, so it was rejected on turns (`2026-12-06-trajectory-9` /
  `2026-12-06-coding-7`). The owner agreed: a real but small saving, and the
  10% bar is not lowered after seeing a result. Run 3 also produced the first
  kept rule (rule 1, in `system.md` since 2026-12-19).

### M3 — Itemized prompt playbook

ACE: rewrites collapse context; deltas don't. Run 1: a whole-text addition
fixed its target and broke a neighbour.

**Plan 2026-12-22:** `2026-12-22-prompt-playbook.md` (six phases; Phases 1–5 built 2026-12-22, Phase 6 left).

- The loop-editable part of the prompt becomes bullets with stable ids
  (`[pb-0007] …`), kept in its own file appended to `system.md`.
- Candidates are deltas: `add`, `edit <id>`, `remove <id>` — applied by code,
  never an LLM rewrite. `replace-section` goes away.
- The ledger keeps per-bullet history: experiments it was in, wins, losses,
  adherence (M5). Bullets that never win become removal candidates.
- Token budget for the playbook; dedup near-duplicates before a candidate is
  scored.
- **Exit:** two runs' worth of kept bullets, no `replace-section`
  candidates, and per-bullet history readable in the report.

### M4 — Archive and staged evaluation

GEPA: Pareto sampling +12.4% vs always-best +6.1%. DGM: no archive 23% vs 50%.

- Keep every scored candidate with per-case pass rates (`~/.freecode/improve/archive/`).
- Next run's parents: the current `system.md` plus archive members that are
  best on at least one case (GEPA), weighted by cases won.
- **Staging** (GEPA minibatch, DGM 10 → 50 → 200): stage 0 scores a
  candidate on its manifest's target cases + a few at-risk neighbours; only
  survivors pay for the full visible split, then held-out.
- Trials fold into a per-case pass rate; a frontier entry needs a case-level
  margin, not one lucky trial (the suites are 100× smaller than GEPA's).
- **Exit:** a run that builds on an archived near-miss and spends ≤ 60% of
  v1's trials per decided candidate.

### M5 — More levers, and measure adherence

- **B. Tool descriptions:** a `FREECODE_TOOL_DESC_FILE`-style hook so a
  candidate can override one tool's description per run; same loop.
- **C. Skills + memory:** the loop may propose a skill or a project memory as
  a candidate, scored the same way. Reconcile with memory extraction: the
  loop is for what helps everyone, extraction for what helps this user.
- **D. Loop settings:** candidates may flip `eval ab`-able env vars.
- **Adherence** ("harness updating ≠ benefit"): for each kept bullet / skill
  / description, a trace fold says whether runs behaved as it says (skill
  loaded, tool chosen, rule's action observed). A change nobody follows is
  removed.
- **Exit:** at least one kept change on a non-prompt lever, and adherence
  reported per kept item.

### M6 — Source-code self-edits (only after M1–M5 hold)

- Candidates are patches proposed by an agent and run inside `freecode night`'s
  envelope, worktree and bubblewrap sandbox; the scorer, split and evals are
  mounted read-only.
- Staged evaluation (M4) is mandatory; full unit tests + typecheck gate before
  any eval spend.
- **Entry criterion:** across ≥ 5 runs of M1–M5, every kept change survived
  its confirmation on the daily model and no kept change was later reverted
  as overfit.

### Later: scheduled runs

`eval improve` as a `freecode night` objective once M2's eval set keeps a
useful failure rate; the morning report is the review surface.

## 6. What we measure about the loop itself

Recorded per run in the report and the ledger, so the loop can be judged:

- decided / inconclusive / kept candidates per run, and trials per decided candidate
- held-out drop rate (stage 1 winners that fail stage 2) — the overfitting signal
- confirmation rate on the daily model
- manifest prediction precision/recall
- lost-trial rate (infrastructure noise)
- per-kept-item adherence (M5)

## 7. Non-goals

- Weight training or fine-tuning.
- Auto-merging into `system.md` (see §2).
- Self-proposal by the scoring model. The proposer/runner split is deliberate;
  evolver strength barely matters (≤ 3.1 pp spread), so a cheaper proposer is
  acceptable when budget is tight.
- Per-turn background self-review (Hermes); memory extraction covers it.

## 8. Open decisions

1. **Runner model.** Haiku 5.5 is cheap but its gains on SWE-style tasks were
   small in the literature. Keep Haiku for search and always confirm on the
   daily model (v1 §7), or search on the daily model directly once budget allows?
2. ~~**Branch policy.**~~ **Decided 2026-12-19 (owner):** one long-lived
   branch, `feat/self-improvement-m2`, carries M1–M5 and merges to `main`
   once, when they hold. M6 stays gated on that (§5).
3. **Subscription runs.** Long runs through the Anthropic OAuth login carry the
   ToS note in `2026-09-05-anthropic-oauth-provider.md` §0.1. Accept for search
   runs, or move scoring to an API key once one exists?
