# M3: itemized prompt playbook

**Status:** plan, 2026-12-22. Phases 1–5 built 2026-12-22; Phase 6 (two live runs) left. Branch `feat/self-improvement-m2`.
Roadmap `2026-12-06-self-improvement-roadmap.md` §5 M3.

## 1. Why

`eval improve` edits the prompt two ways today (`improve/variant.ts`):
`append` adds text after the whole prompt, `replace-section` swaps one
`## ` section's body. Both are whole-text edits, and that is what ACE
measured going wrong: a rewritten context collapsed 18,282 → 122 tokens in
one step and fell below no adaptation at all. Ours did the same thing at
small scale: run 1's proposal fixed its target and broke a neighbour, and
M1's agent #2 rewrote all of `## Goal-driven execution` to change one
sentence and lost `edit-already-applied`.

So the part of the prompt the loop may change becomes a list of short rules
with stable ids, and a candidate becomes one delta on that list (add, edit or
remove one rule), applied by code. Nothing the loop proposes rewrites text
it did not name.

## 2. The playbook

- `apps/core/src/session/prompt/playbook.md`, one rule per bullet:

  ```md
  - [pb-0001] When the user names a specific file, read it first …
  - [pb-0002] …
  ```

  Ids are `pb-` plus four digits, never reused (a removed id stays dead).
- Loaded right after `system.md`, before the user's `APPEND_SYSTEM.md`
  files (`session/prompt.ts` `loadSystemPromptFor`). Rendered under one
  heading (`## Learned rules`), ids stripped (§8 Q2). An empty playbook
  renders nothing, so Phase 1 changes no prompt byte.
- `FREECODE_PLAYBOOK_FILE=<path>` replaces it for one side of `eval ab`
  (the way `FREECODE_SYSTEM_FILE` does), `FREECODE_PLAYBOOK=0` drops it.
- `system.md` itself stops being loop-editable. A person still edits it;
  the loop only ever touches the playbook.

## 3. Deltas

```ts
type PlaybookDelta =
  | { op: "add"; text: string }
  | { op: "edit"; id: string; text: string }
  | { op: "remove"; id: string };
```

- `applyDelta(playbook, delta)` is pure: parse, apply, re-render. `add`
  takes the next unused id. Nothing else in the file moves.
- The proposer's reply carries `delta` in place of `kind` / `section` /
  `text`. `append` and `replace-section` go away (an `append` is an `add`).
- Static checks (`checks.ts`, before any spend), in addition to today's
  evidence and overfit rules:
  - `edit` / `remove` name an id that exists;
  - one rule ≤ 400 characters; the whole playbook after the delta ≤ 2,000
    (§8 Q3), so it cannot grow without bound;
  - an `add` that shares a 6-word run with an existing rule (the shingle
    test `checks.ts` already has) is a near-duplicate: propose an `edit`
    of that rule instead. ACE dedups by embedding at 0.9; shingles are
    what we have without an embedder, and they catch the copy-paste case;
  - an `edit` whose text equals the current one is a no-op.
- The variant one side runs is the whole playbook with the delta applied,
  written to a file and passed as `FREECODE_PLAYBOOK_FILE`.

## 4. History per rule

No new store: the ledger already records every experiment. Each `eval
improve` record gains `playbookDelta` (op, id, text), and
`bulletHistory(ledger, playbook)` folds it into, per id:

- who added it (experiment id, evidence, date) and every later edit;
- every experiment whose delta targeted it, with verdict and case moves;
- age in runs since it last won anything.

The report prints this table; the proposer sees it too, and is told that a
rule which has not helped in a while is a fair `remove` candidate: a
`remove` that keeps every pass and saves tokens or turns wins like anything
else. Adherence (did runs behave as a rule says) is M5.

## 5. Shipping a rule

Still a person (roadmap §2: nothing auto-merges). `freecode eval playbook
apply <experiment-id>` writes that experiment's recorded delta into
`playbook.md` (refusing if the rule it targets changed since), so keeping a
survivor is one command and the file never drifts from what was scored.
`freecode eval playbook list` prints the rules with their history.

## 6. Phases

Each ends with its tests green and a commit.

| Phase | What | Exit |
|---|---|---|
| 1 | `playbook.md` (empty, §8 Q1), parser/renderer, loader, both env vars | ✅ 2026-12-22: `session/playbook.ts` + `prompt.ts`; the shipped prompt is byte-identical (the existing override test still passes unchanged), rules land after `system.md` and before `APPEND_SYSTEM.md`; on `eval ab`'s allowlist; copied into `dist` and embedded in the binary like `system.md` |
| 2 | `PlaybookDelta`, `applyDelta`, the new static checks | ✅ 2026-12-22: `improve/delta.ts`. Line-based (an edit/remove changes one line, an add appends one); an add's id is past every id the file **or the ledger** has used, so a removed id stays dead; checks for a missing target, empty/multi-line/over-400 rules, a >2,000-char playbook, a near-duplicate add, a no-op edit |
| 3 | Proposer contract (digest and agent prompts), variant via `FREECODE_PLAYBOOK_FILE`, ledger `playbookDelta` | ✅ 2026-12-22: `Candidate.delta` replaces `kind`/`section`/`text`; both proposers see the playbook with ids (`playbook.md` in the agent's workdir) and `system.md` as context only; the candidate side runs `FREECODE_PLAYBOOK_FILE`, the baseline the shipped playbook; the ledger records `playbookDelta` with the id an add was given; "already run" compares recorded deltas, not files. `replace-section` and `append` are gone; 445 eval + session tests pass |
| 4 | `bulletHistory`, the report table, the proposer's view of it | ✅ 2026-12-22: `improve/history.ts` (`ruleHistory`), folded from `playbookDelta` in the ledger; the report ends with a "Playbook rules" table (live and removed rules, kept/rejected/open counts, last kept, runs since); both proposers see each live rule's history line under it. A run's own later entries never count as "a run since" |
| 5 | `freecode eval playbook list|apply` | ✅ 2026-12-22: `improve/playbook-apply.ts` + `cli/commands/eval-playbook.ts`. Apply re-applies the recorded delta with the ids the ledger held at its run's start and writes only if that reproduces the scored variant byte for byte; a moved playbook, a second apply, a rejected or pre-M3 entry, or a lost variant is refused |
| 6 | Two live runs | roadmap M3 exit |

**Roadmap exit:** two runs' worth of kept rules, no `replace-section`
candidates, per-rule history readable in the report.

## 7. Risks

- **The suite decides on turn caps.** M1's week: four of the flips that
  sank candidates were one turn over a case's limit (`edit-already-applied`
  ≤ 3, `plan-mode-cannot-write` ≤ 6), and one case
  (`missing-file-look-then-stop`) passes 40% on MiniMax-M3 under the
  shipped prompt. Deltas do not fix that; it makes "two runs' worth of kept
  rules" hard to reach for any proposer. Worth a separate look at those
  caps before Phase 6.
- **Position.** Rules land after all of `system.md`, not beside the section
  they qualify. ACE's playbook is a separate block too; if a rule needs its
  section's context, it has to say so in its own words.

## 8. Decisions (owner, 2026-12-22)

1. **Seed: empty.** Rule 1 stays in `system.md`'s `## Tools` as a hand-kept
   rule; moving it would be an unmeasured prompt change. Phase 1 is
   byte-identical for the shipped prompt.
2. **Ids are stripped** from what the model sees; they live in the file and
   the ledger. (M5's adherence can revisit this.)
3. **Budget: 400 characters a rule, 2,000 for the playbook.**
4. Open: Phase 6's run setup (MiniMax-M3 scoring, MiniMax-M4 proposer,
   `--max-usd 7` as in M1's phase 6?), and whether the suite's turn caps
   (§7) get a look first.

Loading, settled while building Phase 1: a user's `SYSTEM.md` replaces the
shipped prompt **and** its playbook (both are the shipped prompt), while
`FREECODE_SYSTEM_FILE` (an `eval ab` variant of `system.md`) keeps it, so a
prompt experiment still measures the shipped rules.
