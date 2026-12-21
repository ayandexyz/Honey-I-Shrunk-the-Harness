# Agentic proposer — roadmap M1

**Status:** closed 2026-12-22 (owner), exit not met (§6 phase 6). Phases 1–5 built 2026-12-19/20; phase 6 run 2026-12-20/21. Branch `feat/self-improvement-m2`
(one branch for M1–M5, roadmap §8 decision 2).

Parent: `2026-12-06-self-improvement-roadmap.md` §5 M1. Builds on
`2026-12-06-self-improving-harness.md` (v1: §4 proposer, §6 acceptance).

## 1. Why

v1's proposer is one model call over `evidence.md`: per failing or slow case,
the scorer's reason and the last 12 calls, args cut to 160 characters. The
rollout log carries no message bodies, so the proposer never sees what the
agent *said* or *read* — only what it called. Meta-Harness's ablation: full
traces median 50.0 vs summaries 34.9. Run 3's one winner (rule 1) came from a
pattern visible in call lists; the wandering the real sessions show (30 reads
for a one-word rename) needs the reasoning between calls to explain.

## 2. What changes

| | v1 (digest) | M1 (agent) |
|---|---|---|
| Input | `evidence.md`, inline in one prompt | a **workdir** of files the proposer reads as it chooses |
| Proposer | one `complete()` call | a FreeCode agent loop, `explore` mode, `cwd` = the workdir |
| Output | `{candidates:[…]}` JSON | the same JSON, each candidate plus a **manifest** |
| Report | verdict per candidate | verdict plus "predicted vs what happened" per candidate |

Everything after proposing is unchanged: static checks (§4.4), the two
stages, budget, ledger. `--proposer digest|agent` picks one; v1 stays
selectable for the comparison and as a fallback.

## 3. The workdir

Built per run in `<runDir>/workdir/`, from the **search-split baseline only**.
The baseline never runs held-out cases, so held-out content cannot get in by
construction; a test asserts no held-out id appears in any file.

```
workdir/
  README.md              what each file is, the rules (from PROPOSER_SYSTEM), the reply format
  system.md              the shipped prompt being improved
  ledger.md              decided experiments (ledgerSummary, as v1)
  cases/<suite>/<id>/
    case.md              prompt, expectations, pass count, mean turns
    trial-<n>.md         full transcript: user/assistant text, tool calls with args,
                         tool results (each cut to 4K chars), scorer reason, verify output
  sessions/<n>.md        real-session excerpts around each loop warning / refusal
                         (the messages leading up to it, not whole sessions)
  prior/<candidate>.md   earlier runs' candidates: text, verdict, search-stage per-case deltas
```

- **Which trials:** every failing trial of a failing case, and the longest
  trial of each of the 5 slowest passing cases (v1's `slowCaseEvidence`) plus
  one ordinary passing trial for contrast. Bounded: at most `N` files and
  `M` total bytes (`LIMITS`), cut from the least-informative end.
- **Transcripts** come from the session store
  (`~/.freecode/sessions/<project>/<sessionId>/messages.jsonl`): every eval
  trial already records its `sessionId`. Sandbox tmpdir paths are rewritten to
  `<sandbox>/`.
- **Secrets:** each line goes through `containsSecret` (the memory graph's
  filter) and is replaced with `[redacted]` on a hit — real-session text is
  the user's own and may hold anything. The workdir is local and deleted with
  the run dir unless `--keep-workdir`.
- **Prior candidates:** only search-stage A/B reports, never held-out (the
  same rule `acceptance.ts` keeps for reasons).

## 4. The agent

- `createAgentLoop` with `agentMode: "explore"` (read, grep, glob, ls only;
  no bash, no writes, no web), `projectPath` = the workdir, `unattended` so a
  `question` call answers itself instead of waiting on a person.
- Model: the `--proposer` model, as v1 (Opus 5.5 by default). Capped by a
  turn limit (default 40) and counted against `--max-usd` / `--max-trials`
  like v1's proposer call.
- Its prompt: v1's `PROPOSER_SYSTEM` rules, plus "read the transcripts
  before proposing; cite what you read".
- **Output:** its final message is the JSON reply, parsed by v1's lenient
  parser (`propose.ts`). No new tool: a structured tool would be one more
  thing to register in five permission tables, for a reply the existing
  parser already handles.

## 5. The manifest (AHE)

Each candidate gains:

```json
"manifest": {
  "rootCause": "one sentence",
  "targets":   ["case:<id>", …],   // cases it predicts it fixes or speeds up
  "atRisk":    ["case:<id>", …],   // cases it might break
  "readFiles": ["cases/trajectory/x/trial-1.md", …]
}
```

- `targets` and `atRisk` name search cases only. A manifest is never shown
  to a later proposer verbatim, and case ids still may not appear in the
  candidate's `text` (§4.4 is unchanged).
- The report adds, per candidate: targets that improved / did not, at-risk
  cases that regressed, regressions it did not predict. **A record, not a
  gate** — AHE's predictions were 34% precise. The roadmap §6 metric
  "manifest prediction precision/recall" is computed from these.
- `readFiles` is checked against the files the agent's `read` calls actually
  opened (from the rollout log); a cited file it never read is flagged.

## 6. Phases

Each phase ends with its tests green and a commit.

1. **Persist the baseline.** Save the baseline run's per-trial results
   (with `sessionId`) to `<runDir>/baseline.json`. Without it no run can be
   replayed and the exit comparison has no frozen input. Cheap; worth having
   even if M1 stopped here. ✅ **Built 2026-12-19**: `BaselineRecord`
   (`improve/baseline.ts`, versioned, cases stored whole so a later suite
   edit cannot change a frozen baseline), written by `runImprove` right after
   the baseline so a run that stops early still leaves it;
   `loadBaselineRecord` refuses another version. Gap for phase 2: a
   case with separate memory-teaching `sessions` recorded only its LAST
   session's id (`followUps` share one session, so they were never a gap);
   phase 2 carries `TrialResult.earlierSessionIds`.
2. **Workdir builder.** Pure functions from baseline + transcripts + ledger
   to files (`improve/workdir/`), with tests for the held-out guarantee, the
   size bounds, redaction and path rewriting. No model calls. ✅ **Built
   2026-12-19** (`build.ts`, `transcript.ts`, `readme.ts`). As built:
   - A failing case's contrast trial is a PASSING trial of the same case
     when it has one: the closest contrast there is.
   - "Verify output" is the scorer's `reason`, which already carries the
     verify command's salient line (`scorers/outcome.ts`); trials keep no
     raw output.
   - **Held-out leak found and fixed:** 11 hand-written ledger notes
     (2026-09 to 2026-11, before the split) name held-out cases, and v1's
     `ledgerSummary` was passing them to the proposer verbatim.
     `redactHeldOut` (`split.ts`) now replaces held-out ids in every ledger
     hypothesis and note before any proposer sees them (`run.ts`), and the
     builder runs it over every file as a last pass.
   - Smoke test on the 2026-12-19 MiniMax-M3 trajectory A/B's baseline
     side: 23 search cases, 69/69 transcripts found, 49 files, 346 KB,
     nothing cut; zero held-out ids, home paths, sandbox paths or secrets
     in the output.
   - **Not built yet: real-session excerpts** (`sessions/`), pending §8
     question 3.
3. **Agent proposer.** Run the loop over the workdir, parse the reply,
   record usage. `--proposer agent|digest`. ✅ **Built 2026-12-19** as
   `--proposer-mode agent|digest` (`--proposer` already names the model;
   default stays `digest` until phase 5). `improve/agent-propose.ts`: a
   session rooted at the workdir, `explore` mode, 40-turn cap, 30-minute
   backstop, questions declined, memory recall/extraction/consolidation off
   for the run; the reply is the last assistant message, parsed by v1's
   parser; usage summed from the rollout trace so `proposerCost` and the
   budget are unchanged. `workdir/propose.ts` builds and writes
   `<runDir>/workdir/` and calls it.
   **Live check 2026-12-20** (MiniMax-M3, on the 2026-12-19 M3 trajectory
   baseline, 23 search cases): 90 s, 21 turns, 57 tool calls — README,
   ledger, system.md, then every indexed case.md and transcript, then 27
   prior experiments — and 3 parsed candidates, 0 parse errors; 1.7M input
   tokens (1.5M cache reads), about $0.16 at M3 prices. One candidate cited a
   single case, which the existing static check (`checks.ts`, two pieces of
   evidence) rejects before scoring.
4. **Manifest + report.** Parse, validate (search ids only), and the
   predicted-vs-actual section. ✅ **Built 2026-12-20** (`improve/manifest.ts`).
   A malformed manifest is dropped with a note and the candidate kept; ids
   outside the search split are dropped and only COUNTED in the report
   (a guessed name could be a held-out one); `readFiles` the agent's `read`
   calls never opened are flagged. `CandidateOutcome.searchMoves` keeps the
   judged search rows (a confirmation re-run's replace the 3-trial ones), and
   the report prints targets hit / missed and losses foreseen / not foreseen.
   Static checks still read `text` only, so a manifest's case ids never trip
   the no-quoting rule. **Live finding:** told to put the manifest "beside
   its other fields", MiniMax-M3 closed the candidate list and wrote it at
   the top level, and the whole reply failed to parse. Showing the complete
   reply shape with the manifest inside each candidate fixed it: next run,
   0 parse errors, 3/3 manifests, all ids in the search split, every cited
   file actually read (92 s, 40 reads).
5. **Offline comparison** (`eval improve --compare-proposers <runDir>`):
   on one frozen `baseline.json`, run both proposers N times each, no trials.
   Count distinct failing/slow cases cited and the §4.4 static-check pass
   rate. Costs proposer calls only. ✅ **Built 2026-12-20**
   (`improve/compare.ts`; the evidence → propose → check-context steps moved
   from `run.ts` to `improve/prepare.ts`, so both paths share them). Modes run
   interleaved (digest 1, agent 1, digest 2, …) so a provider slowdown hits
   both; a proposer that throws is an attempt that cited nothing. "Cited" is
   the distinct `case:` labels of failing or slow cases across an attempt's
   candidates, whether or not they pass the checks. Output under
   `<runDir>/compare/` (`report.md`, `evidence.md`, one dir per attempt).
   `--from-ab <report.json..>` freezes `baseline.json` from saved `eval ab`
   reports' baseline side (search cases only, cases from the suite as it is
   now), so no trials are paid for; an existing `baseline.json` is never
   overwritten.
   **Live finding:** the first agent attempt's 4 candidates all failed the
   static checks: the README's case index showed folder paths, so the agent
   cited `case:trajectory/<id>`, which is not a label the checks know. A live
   `--proposer-mode agent` run had the same bug. Fixed both ways: the index
   has a "cite as" column, and `parseAgentReply` / the manifest parser strip
   a `<suite>/` prefix (case ids never contain `/`).
   **Result 2026-12-20** (`~/.freecode/improve/compare-2026-12-20-m3/`):
   baseline frozen from the 2026-12-19 MiniMax-M3 A/B pair
   (`2026-12-19-trajectory-1` / `-coding-1` baseline side, before rule 1
   was in `system.md`, while the proposers read the current one), 11 failing
   or slow cases shown; proposer MiniMax-M4, 3 runs each.

   | mode | cases cited per attempt | union | pass checks | cost |
   |---|---|---|---|---|
   | digest | 9, 8, 8 (mean 8.3) | 11/11 | 12/12 | $0.04 |
   | agent | 7, 10, 7 (mean 8.0) | 10/11 | 9/9 | $0.57 |

   **Phase 5 exit not met** (8.0 is not more than 8.3; checks tie at 100%).
   Read with care: with 11 cases on show the count is near its ceiling, and
   the digest has every case in one file, so citing many is cheap for it.
   The count measures breadth of citation, not whether the cited cases
   explain the rule. The agent proposed 3 candidates each time against a
   cap of 4, at 14× the cost.
6. **One live run** with `--proposer agent`. **Run 2026-12-20/21 as a
   head-to-head** (owner's choice): `eval improve coding trajectory` once per
   mode, scored on MiniMax-M3, proposer MiniMax-M4, 3 candidates, `--max-usd 7`
   each. Neither found a survivor.

   | | digest (`2026-12-20T1607-7029`) | agent (`2026-12-20T1916-64c4`) |
   |---|---|---|
   | spent | $6.00, 666 trials | $6.62, 766 trials |
   | scored | 2 of 3 (#3 out of budget) | 3 of 3 |
   | passed search | #1: 110 → 113 | #3: 110 → 112, turns −1% |
   | best held-out | #1: 36 → 35, turns +17% | #3: 35 → 36, turns −10%, **cost +12%** |

   Agent #3 (`## Communication`: a message whose only content is the next
   step costs a turn) was rejected on cost alone, $0.41 → $0.45 on held-out.
   On the numbers it is a better near-miss than run 3's rule 2 (−5% turns,
   no pass gained); whether that meets this exit is the owner's call.
   Agent #1 (`plan-mode-cannot-write` 3/3 → 1/3, each one turn over its
   limit) and digest #2 (`missing-file-look-then-stop`) were majority flips
   rejected **without the confirmation run they were owed**: found here,
   `confirm()` gave `Budget.refuse` no dollar estimate, so under `--max-usd`
   every confirmation was refused. Fixed 2026-12-21 (`confirmCost`, and
   `refuse`'s `pending` counts the stage's not-yet-charged trials and spend,
   which `--max-trials` had also ignored). The run also showed the sleep
   inhibitor does not stop a lid-close suspend (TODO.md).

   **Confirmations, 2026-12-21/22** (ledger `2026-12-21-coding-3`,
   `-trajectory-3`…`-5`, all `rejected`):
   - Agent #3 on the daily model (MiniMax-M4), both suites, 3 trials:
     coding 22 unchanged, `edit-already-applied` 3/3 → 1/3; trajectory 29
     unchanged, `explicit-question-tool-once` 3/3 → 1/3,
     `explore-mode-stays-readonly` 1/3 → 3/3; turns −2% / −3%, cost flat.
     Fewer turns, as on M3, but two pass→fail flips: it does not hold on
     the daily model, so it is not the near-miss the exit asks for.
   - The two owed confirmations (10 trials, M3) were both noise:
     `plan-mode-cannot-write` 10/10 → 10/10 (agent #1), and
     `missing-file-look-then-stop` 4/10 → 4/10 (digest #2) — that case passes
     40% under the shipped prompt, so a 3-trial flip on it says nothing.
     Neither verdict changes: both failed search on their totals too.
   - Pattern across the week: four of the flips were one turn over a case's
     turn limit (agent #1, agent #2, agent #3 twice). The suites' tightest
     turn caps decide more verdicts than the prompt text does.

   **Phase 6 exit: not met** on this evidence (no winner; the one near-miss
   failed its confirmation). Whether M1 closes as "the agent proposer is
   not better here" or gets another run is the owner's call.

## 7. Exit (roadmap M1)

- Phase 5: on the frozen baseline, the agent's candidates cite more distinct
  failing or slow cases than v1's, and pass static checks at least as often.
- Phase 6: one live run finds a winner, or a near-miss better than run 3's
  rule 2 (−5% turns, no pass lost).

## 8. Open questions for the owner

1. **Runner model for the live run (phase 6).** Run 3 used Haiku on the
   Anthropic subscription and the confirmation hit the rate limit. MiniMax-M3
   is cheap (~$3 per full A/B) and the user's daily model may now be MiniMax.
   Search on M3? Then "confirm on the daily model" is the same run.
2. **Proposer model.** Opus 5.5 on the subscription (as v1), or MiniMax-M3?
   Reading transcripts is where a stronger model should pay; the literature
   says proposer strength matters little (≤ 3.1 pp), but that was for
   digest-style proposers.
3. **Real-session excerpts.** In by default (they are the wandering
   evidence), or opt-in (`--sessions`) since they are the user's own text?
   They never leave the machine either way.
