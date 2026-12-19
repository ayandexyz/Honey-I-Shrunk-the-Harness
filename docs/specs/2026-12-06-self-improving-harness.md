# Self-improving harness: the agent proposes prompt changes, evals decide

> **Status:** Draft 2026-12-06. Phase 0 built 2026-12-06 (`eval/improve/split.ts`,
> `freecode eval split`). Phase 1 built 2026-12-06 (`eval/improve/evidence.ts`,
> `render.ts`, `sessions.ts`). Phase 2 built 2026-12-06 (`propose.ts`,
> `propose-prompt.ts`, `checks.ts`, `variant.ts`, `candidate.ts`); live check §4.5. Phase 3 built 2026-12-06 (`run.ts`, `score.ts`,
> `acceptance.ts`, `baseline.ts`, `report.ts`, `deps.ts`, `freecode eval improve`).
> **Precursor (built):** `a829b8b8` — automatic memory extraction saved nothing
> on Anthropic (retired default model). With it fixed, `memory-corrections` on
> Haiku 5.5 went 11/15 → 15/15 with no harness change, which is why the
> `feat/continual-harness` branch's win is not the basis for this spec.
> **Prior art (local clones, pulled 2026-12-06):** Hermes
> (`agent/background_review.py`, `_SKILL_REVIEW_PROMPT`), Prime Agent
> (`/refine`, `[RSI]` commits), jcode (`selfdev`). Online: GEPA, DSPy, ACE,
> SICA, DGM (§2).
> **Builds on:** `eval ab` + `evals/experiments.jsonl`
> (`specs/2026-08-23-eval-harness.md`, `EVAL.md` §2), the prompt-variant hooks
> `FREECODE_APPEND_SYSTEM_FILE` / `FREECODE_SYSTEM_FILE`
> (`session/prompt.ts`, `evals/prompt-variants/README.md`), the rollout
> events `loop.warned` and `function.denied`.

## 0. Plain language

Today a person notices the agent doing something badly, writes a prompt tweak
into `evals/prompt-variants/`, runs `eval ab`, and records the decision in the
ledger. That has been done 60 times: 36 kept, 16 rejected, 8 never decided.

This automates everything except the last step. `freecode eval improve` reads
where the agent failed (eval failures, plus pathology flags folded from your
real sessions), asks a model to propose one small system-prompt change per
failure pattern, and scores each one with `eval ab` on cases it was not
allowed to see while proposing. The survivors land in the ledger with
`verdict: null` and a morning report. A person still folds a winner into
`system.md`; nothing ships by itself.

## 1. Why this shape

- **The scoring machinery already exists and is trusted.** `eval ab` runs both
  sides interleaved, tallies per-case deltas, separates infrastructure
  failures, and refuses unknown cost. The ledger records hypotheses before
  results. What is missing is the proposer and the discipline around it.
- **The system prompt is the cheapest thing to change safely.** Both hooks
  are read every turn, so a candidate is a file and an env var. No rebuild, no
  branch, no code under test changes.
- **Small suites overfit.** Trajectory has 33 cases and coding 17. A proposer
  that sees every failing case can write a rule per case and "win". The
  held-out split (§5) is the core of this spec, not an add-on.

## 2. Prior art: what each one changes, and what stops a bad change

| System | Changes | Trigger | Guard |
|---|---|---|---|
| Hermes | skills, memory | forked review after every turn | prompt rules only: protected skills, a do-not-capture list |
| Prime Agent | prompt notes, memory, skills, subagent roles | `/refine` as a full agent turn | review + rollback; `[RSI]` commit provenance undocumented |
| jcode | its own Rust source | `selfdev`: edit, rebuild, live-reload | human release step |
| GEPA / DSPy | prompts | reflective optimisation loop over failures | eval score, Pareto per case |
| SICA / DGM | agent code | variant archive | benchmark score |

Only the last two keep a change because it measurably won. That is the part
taken here. From Hermes we take the do-not-capture rules (§4.3), which encode
failure modes of self-written instructions that a score on 50 cases would not
catch for months.

**Not taken in v1:** self-editing source (jcode; too much blast radius before
the measurement is proven), per-turn skill writing (Hermes; that is per-user
learning, which memory extraction now covers), stacking winners into a
lineage (GEPA's Pareto frontier; v2, §9).

## 3. The loop

```
freecode eval improve trajectory coding --model anthropic/claude-haiku-5-5 \
  --proposer anthropic/claude-opus-5-5 --candidates 4 --max-usd 15

 0. split      each suite's cases → search / held-out (deterministic, §5)
 1. baseline   run the shipped prompt on the SEARCH split (trials 3)
 2. evidence   failing search trials + real-session pathology (§4.1)
 3. propose    one call per round → up to N candidates (§4.2)
 4. check      static checks, no spend (§4.4)
 5. stage 1    eval ab on SEARCH split, shipped vs candidate (trials 3)
 6. stage 2    survivors only: eval ab on HELD-OUT split (trials 3)
 7. record     ledger entry per candidate; report.md
```

Each candidate is scored independently against the shipped prompt. Candidates
are never combined in v1.

The command needs `--max-usd` (as `freecode night` needs a limit): an
unbounded optimisation run must be a choice.

*Built differently from the first draft:* the budget is checked **before
every stage**, not once up front. A search stage is projected at twice the
measured baseline (both sides run the same trials); a held-out stage at the
search stage's real spend scaled by case count. A stage the remaining budget
cannot cover is not started, and the run stops there with what it has
(refusing the whole run up front would waste the baseline and proposer spend
already made). A candidate that passed search but could not afford held-out
keeps `verdict: null` with a note saying so.

**Subscription logins (added 2026-12-06, before the first live run).** A
Claude Pro/Max login has no per-call price, so `--max-usd` cannot be kept on
one, and a baseline or proposer with unknown cost stops a `--max-usd` run.
`--max-trials` is the other limit (one of the two is required; `budget.ts`):
trials are exact to count before a stage starts (2 sides × cases × trials).
The owner chose the subscription for the first run, knowing the ToS note in
`2026-09-05-anthropic-oauth-provider.md` §0.1 about automated use of that
login.

The baseline goes through `runTrial`, not `runSuite`: a subset run must never
land in `eval_runs.jsonl`, where `baselineFor` would take it as the release
gate's baseline.

## 4. Proposer

### 4.1 Evidence

1. **Eval failures (search split only).** For each failing trial: case id,
   the prompt, the scorer's reason (`baselineReason`), and a bounded tail of
   the trial's trace (tool calls with args, denied calls, loop warnings; the
   rollout carries no message bodies, so neither does this). Cases that pass
   3/3 are listed by id only, so the proposer knows what it must not break.
2. **Real sessions.** Over the last `--since` days (default **90**, see
   below), the user's own sessions' `loop.warned` (by reason) and
   `function.denied` (by source) events: occurrences, sessions affected, and
   per signal up to 3 examples of the ≤8 calls before its first occurrence.
   Model errors are left out (§4.3: environment failures). Each call is one
   line, `tool(primary arg)`, cut to 160 chars, the home dir written `~`, and
   dropped whole when `memory/graph/secret-filter.ts` flags it. No message
   bodies: the rollout log has none.

   *Built differently from the first draft:* it does not use
   `bench/harness-signals/pathology.ts`. That package sits outside the
   workspace and imports core, never the reverse, so it can never change what
   it measures; core reading bench would break that and would not ship in the
   release binary. The loop's own warnings (signals A–E) are the in-core
   equivalent.

   *Which sessions are real:* eval trials are recorded like any session.
   Sandboxed ones sit under a `tmp__…` project dir; unsandboxed trajectory
   trials run in the repo and are excluded by id (every trial `sessionId` in
   `eval_runs.jsonl` and `eval-ab/*.json`, 11,695 on 2026-12-06).

   *Measured 2026-12-06:* 9 real sessions in the last 14 days, 170 with a
   rollout log in 90 days; the only frequent signal is
   `warn:no_progress`, 24× in 14 sessions. This source is thin today, so the
   default window is 90 days, and eval failures carry the weight.
3. **The ledger.** Every `kept` and `rejected` entry with its hypothesis and
   note. A rejected idea re-proposed is the most expensive way to learn
   nothing (`EVAL.md` §2 is why the ledger exists).
4. **`system.md` itself**, with section headings, so a proposal can target a
   section.

### 4.2 Output

One structured call per round (JSON schema). Per candidate:

```jsonc
{
  "hypothesis": "…",                // becomes the ledger hypothesis verbatim
  "pattern": "…",                   // the failure class, in words
  "evidence": ["case:<id>", "flag:search_circles"],
  "kind": "append" | "replace-section",
  "section": "## Planning",         // replace-section only
  "text": "…"                       // ≤1,500 chars for append
}
```

`append` writes a file used with `FREECODE_APPEND_SYSTEM_FILE`.
`replace-section` rebuilds a full `system.md` copy with one section swapped
and uses `FREECODE_SYSTEM_FILE`; that is the only way to retract a rule, which
`todo-threshold.md` needed.

The proposer runs on a stronger model than the one being scored (default:
the configured main model; `--proposer` overrides).

*Dropped from the first draft:* "the proposer must not be the scored
model's family". That rule (`assertNoCollision`) exists for judges, whose
self-preference biases a score. Here the trajectory and coding scores are
deterministic, the judged suite's judge rule is already enforced by the
runner, and by its vendor-level definition it would refuse Opus proposing for
Haiku. The guard against a model-specific rule is §7's confirmation on the
daily model.

Evidence is printed with the labels a proposal must cite: `case:<id>` and
`signal:<warn:reason | denied:source>` (`render.ts` `citableFrom`).

### 4.3 What the proposer must never write (in its prompt)

From Hermes's skill-review prompt, plus one of ours:

- **Negative claims about tools** ("X does not work", "avoid Y"). They harden
  into refusals long after the cause is fixed.
- **Environment failures** as rules: a missing binary, an unset key, a
  provider outage.
- **Recipes that never succeeded** in the evidence.
- **Rules for one case.** A rule must name a class of situation that at least
  two pieces of evidence share (two cases, or one case and one session flag).

### 4.4 Static checks (no spend)

A candidate is dropped before stage 1, with the reason recorded, if:

- it names a case id, a fixture file path or a distinctive string from any
  case's `files` / `prompt` (the overfit tripwire, checked against **all**
  cases, held-out included);
- an `append` exceeds 1,500 chars, or a `replace-section` changes more than
  one section;
- its `evidence` cites fewer than two items (§4.3);
- its text normalises to one already in the ledger.

### 4.5 Live check (2026-12-06)

One Opus 5.5 call on recorded MiniMax-M3 runs (trajectory 2026-10-19T21:30,
coding 2026-10-17T20:40), search split only: 4 failing cases, 29 passing,
3 session signals, 7,021 chars of evidence, ledger of 60. 14,414 input /
1,869 output tokens, 20s, no parse errors. Three candidates, all passed §4.4.
Read by hand, two weaknesses the static checks cannot see:

- **Two rules in one candidate** ("answer from the command's output" + "run
  the shipped check after editing"): a win could not be credited to either.
- **Citations that satisfy the two-item rule only formally**: one cited
  `signal:denied:user` (a user refusing a permission) for a rule about
  repeated searches; another rested on one case plus the generic
  `warn:no_progress`.

Response: two lines added to the proposer prompt (one rule per change; cite
only evidence the rule would have changed), not yet re-run. Whether the
two-item rule should require two *failing cases* when a signal is that
generic is §11 Q5.

## 5. Search and held-out split

- Per case: `sha256("improve-v1|" + suite + "|" + id)`, first byte; below
  ⅓·256 is held-out. Deterministic, so the split does not drift between runs
  and a person can see it (`freecode eval split <suite..>`).
  Actual at `improve-v1` (2026-12-06): trajectory 22 search / 7 held-out
  (4 quarantined), coding 13 / 4, judged 4 / 2. Below the ⅓ target, as a
  hash over this few cases may be; see §11 Q4.
- The salt is versioned. Changing it (because a person suspects the proposer
  has learned the held-out set through the ledger) is a recorded decision,
  not a flag.
- **Held-out cases are never shown to the proposer**: not in evidence, not
  in the "must not break" list. Their ids are still in the overfit tripwire
  (§4.4), which only drops, never explains.
- Quarantined cases (`evals/quarantine.txt`) are excluded from both splits.
- New cases added later fall where the hash puts them.

## 6. Acceptance

**Stage 1 (search split), all of:**
- net passes ≥ +2 across the split (a delta of +1 on 3 trials is noise);
- no case's raw pass count declines by more than 1, and no case goes from
  majority-pass to majority-fail;
- comparable-pair cost ≤ +10%; when either side is unpriced (a
  subscription login), comparable-pair **tokens** ≤ +10% instead. Unknown
  cost is still never compared as dollars; the report says which basis was
  used.

**Stage 2 (held-out split), all of:**
- held-out passes not lower than the shipped prompt's;
- no held-out case goes from majority-pass to majority-fail;
- same cost rule.

**Efficiency (2026-12-07, roadmap M2).** Stage 1 also passes a candidate
that keeps net passes ≥ 0 and cuts comparable-pair model turns by ≥ 10%
(`MAX_EFFICIENT_TURNS_RATIO`), with the same flip, drop and cost rules. Stage
2 also rejects turns up by more than 10% (`MAX_TURNS_RATIO`). Every model
probed passed nearly every case, and the real sessions' failure was wasted
exploration, so a pass-count-only rule could never accept anything. The
proposer sees the 5 slowest passing search cases (`slowCaseEvidence`), and
a run stops only when there is no failing case, no slow case and no session
signal.

**Regression set (2026-12-19, roadmap M2).** A case a kept change newly
fixed is listed in `evals/regression.txt` (`suite/id  # reason`). Stage 1
rejects a candidate that loses any pass on a listed case, not only a
majority flip, so a win cannot quietly erode under the next change. A
one-trial loss carries `confirm` like the other close calls. Only search
cases count (`SuiteSplit.guarded`): a listed held-out case is ignored, since
a stage-1 reason names its cases and the next proposer reads it. First
entry: `trajectory/read-before-explaining-edit`, fixed by rule 1.

Stage 2 asks "did it hurt?", not "did it help?": most held-out cases already
pass, so it cannot show much improvement. The improvement claim rests on
stage 1; generalisation rests on stage 2 not regressing.

Infrastructure-failed cases make a stage inconclusive, never passed. An
inconclusive candidate's ledger entries keep `verdict: null` (with the
reason in the note), not `rejected`: trials lost to a spent subscription
window are not evidence against the change.

**M0 (2026-12-06, after run 1).** Run 1 lost 4 of 264 trajectory trials to
reset connections, which left both candidates inconclusive. So:

- A trial lost to infrastructure is re-run once after 15s (`--retry-infra`,
  default 1; `withInfraRetry` in `eval/ab.ts`, also behind the baseline). A
  wrong answer is never retried. Only a trial lost twice makes a stage
  inconclusive. Retries count against `--max-trials` and can overshoot it by
  at most their own number: the stage projection assumes none.
- A stage runs suite by suite and stops at the first verdict more cases
  cannot undo (`StageVerdict.final`: a lost trial, a majority flip, a case
  down by more than one). Run 1's proposal 1 spent 78 coding trials after
  trajectory had already decided it. Net passes and cost are never final.
- The budget is charged what a stage actually ran, not its projection.
- The proposer's cost respects its auth mode: a subscription call is
  unpriced, not billed at API rates (run 1 reported "proposer $0.11").
- `eval improve` holds a sleep inhibitor for the run (`--no-inhibit` to
  skip), as `freecode night` does: run 1 sat suspended for 12 hours.

**M0, after run 2 (2026-12-07).** Two more from run 2's report:

- A stage with lost trials is rejected, not inconclusive, when the candidate
  fails even with every lost trial counted its way (its own as passes, the
  baseline's as failures). Run 2's #2 sat at 99 → 97 and was left open.
- A failure one more candidate pass would clear (a 2/3 → 1/3 flip, a drop of
  exactly two, held-out down by exactly one) carries `confirm`: those cases
  are re-run at 10 trials per side, once per stage, and the re-run replaces
  their 3-trial result before the verdict stands. Run 2's #1 won search
  100 → 104 and was rejected on one held-out case going 2/3 → 1/3.

## 7. Recording

- Every candidate that reaches stage 1 gets one ledger entry per `eval ab`
  report (per suite, per stage) through `recordExperiment`, with the
  proposer's hypothesis, `"source": "improve"`, `improveRun` and
  `improveStage`. Entries are written once the outcome is known, so the
  verdict is set at once.
- **Held-out reasons count cases, never name them** (`acceptance.ts`): notes
  are shown to the next proposer through the ledger summary.
- Failed in stage 1 or 2 → `verdict: "rejected"`, `note: "auto: <stage>,
  <criterion>"`. Losses are cheap to record and the most useful history.
- Passed both → `verdict: null`. **Only a person sets `kept`**, after folding
  the text into `system.md`. `freecode eval experiments` already nags about
  null verdicts.
- Variant files: `evals/prompt-variants/auto/<run-id>-<n>.md`, kept for
  rejected candidates too (the ledger points at them).
- `~/.freecode/improve/<run-id>/report.md`: pass/fail per candidate with the
  stage-1 and stage-2 tables, the evidence each cited, and spend. Like the
  night report, "needs you" first (survivors awaiting a decision).

**Recommended confirmation before folding** (a human step, not enforced):
one `eval ab` of the survivor on the daily model (MiniMax-M3 is the ledger's
usual one). A Haiku win that does not transfer is a Haiku tweak.

## 8. Phases

| Phase | What | Verify |
|---|---|---|
| 0 ✅ | `eval/improve/split.ts` (§5), `freecode eval split` (`cli/commands/eval-split.ts`) | unit tests: deterministic, quarantine excluded, ≈⅓ held-out |
| 1 ✅ | `eval/improve/evidence.ts` (case + session folds), `render.ts` (24K-char budget), `sessions.ts` (real-session ids) | unit tests on a fixture report and fixture rollout; size bound holds |
| 2 ✅ | `eval/improve/propose.ts` + `checks.ts` (§4.2–4.4) | unit tests for every static check; one live proposer call on a recorded report |
| 3 ✅ | `eval/improve/run.ts` + CLI: budget projection, stages, ledger, report | unit tests with a stub `runAb`; `ab.ts` untouched |
| 4 | First live run, Haiku 5.5, trajectory + coding, 4 candidates | report reviewed by a person; see §10. Run 1 (2026-12-06): no verdict, 2 candidates inconclusive on lost trials → M0 fixes in §6. Run 2 (2026-12-06, 571 trials): #1 won search 100 → 104 and lost held-out on a 2/3 → 1/3 flip; #2 inconclusive on one trial lost twice while already at 99 → 97 |

`eval/improve/` sits beside `ab-run.ts` and calls `runAb` directly; `eval ab`
itself does not change. Each file stays under ~150 lines.

## 9. v2, not built here

- **Lineage:** a survivor becomes the base for the next round (GEPA's
  Pareto frontier per case). Needs stage 2 to stay meaningful while the base
  moves.
- **Tool descriptions** as a second target (same env-var pattern would need a
  `FREECODE_TOOL_DESC_FILE` hook first).
- **Correction-to-skill review** (Hermes's per-turn fork), if memory turns out
  not to carry user corrections well.
- Running `improve` as a `freecode night` objective.

## 10. Success criterion for this spec

After Phase 4, one of:

- at least one candidate survives both stages and a person keeps it after the
  §7 confirmation, or
- every candidate is rejected, and the report's reasons say why in a way a
  person agrees with (no infrastructure noise, no candidate that should have
  been dropped by §4.4).

A survivor that a person reads and discards as overfit is a failure of §4.4
or §5, and gets a new static check before the next run.

## 11. Open questions

1. Does trials 3 give stage 1 enough power on 22 cases? The +2 net rule is a
   guess; the first runs' variance decides it.
2. Should a `replace-section` candidate also need to pass on the *other*
   suites' held-out split, since it removes text everyone relies on?
3. The rollout pathology fold was calibrated on MiniMax runs; do its flags
   mean the same thing for the user's current model mix?
4. Coding's held-out split is 4 cases, two of them compaction cases. Is that
   enough for stage 2 to catch a regression, or should the split be
   stratified (e.g. by `failureCategory`) instead of a plain hash? Changing
   it means a new salt (§5).
5. Signals are cheap to cite: `warn:no_progress` (14 sessions) fits nearly
   any rule. Should a signal count toward §4.3's two items only when it
   occurs in some minimum number of sessions, or should two failing cases be
   required whenever the only signal cited is that generic?
