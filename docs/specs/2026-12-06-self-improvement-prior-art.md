# Self-improvement: prior art, read 2026-12-06

> **Status:** Research notes, input to the self-improvement roadmap. Not a spec.
> **Companion:** `2026-12-06-self-improving-harness.md` (v1, built) — its §2
> table was written from memory; this file replaces it with what the papers
> and code actually say.
> **How read:** arXiv HTML + repo READMEs, fetched 2026-12-06. Some long papers
> came back partly as an extracted summary; numbers marked † come from that
> part and should be checked against the PDF before quoting them elsewhere.

## 0. The short version

Five findings change what FreeCode should build next:

1. **Raw traces beat summaries for the proposer** (Meta-Harness ablation:
   median 50.0 with full traces vs 34.9 with LLM summaries vs 34.6 scores-only).
   v1 renders evidence into a 24K-char digest. That is the "summary" arm.
2. **The system prompt is the weakest thing to edit** (AHE single-component
   ablation†: memory-only 75.3, tool-only 73.0, middleware-only 71.9,
   system-prompt-only 67.4 against a 69.7 seed). v1 only edits the prompt.
3. **Whole-text rewrites collapse; itemized deltas don't** (ACE: a rewritten
   context went 18,282 → 122 tokens in one step, accuracy 66.7 → 57.1, below
   the no-adaptation baseline). Proposal 1 in our first run fixed its target
   and broke a neighbour — the same interaction problem.
4. **Always comparing against today's best stalls; keeping an archive doesn't**
   (GEPA: Pareto sampling +12.4% vs always-best +6.1%; DGM: no open-ended
   archive 23.0% vs 50.0%). v1 compares every candidate against `system.md` only.
5. **A harness edit helps only if the model loads and follows it** ("Harness
   Updating Is Not Harness Benefit": Haiku 4.5 gained 2.4 pp on SWE but
   15.1 pp on SkillsBench; weak models load skills 25% of the time vs ~96%).
   Measure *adherence*, not just pass rate — FreeCode's rollout log already
   can (did the skill load, did the tool fire).

And one confirmation: **Self-Harness's acceptance rule is v1's rule** —
held-in Δ≥0 and held-out Δ≥0 and one of them >0, trade-offs rejected even when
the total rises. It worked on 3 benchmarks × 3 models (e.g. TB2 MiniMax M2.5
42.2 → 53.9). v1's §6 is on solid ground.

## 1. What each system changes, and how it stops a bad change

| System | Edits | Proposer sees | Keeps a change when | Archive / lineage |
|---|---|---|---|---|
| **Meta-Harness** (Lee et al. 2026, arXiv 2603.28052, `stanford-iris-lab/meta-harness`) | whole harness file: prompts, tool defs, completion check, context mgmt | **a filesystem** of every prior candidate's source, scores and raw traces; Claude Code reads ~82 files/iteration with grep/cat | on the Pareto frontier of the search set; test set behind a one-way "finalize" | full history on disk; proposer picks its own parent |
| **AHE** (Lin et al. 2026, 2604.25850) | 7 component types as files: prompt, tool desc, tool impl, middleware, skill, subagent config, memory | debugger-agent reports per task + overview, then raw logs, plus a **change attribution report** (each past edit: KEEP / IMPROVE / ROLLBACK) | best iteration by pass@1 (no held-out gate — a stated weakness) | file-level revert next round |
| **Self-Harness** (Zhang et al. 2026, 2606.09498) | harness definition: instruction, tools, verification guidance | failure *patterns* clustered by (cause, causal status, mechanism); **passing behaviours to preserve**; summaries of prior edits | Δheld-in ≥ 0, Δheld-out ≥ 0, one > 0 | sequential |
| **GEPA** (Agrawal et al. 2025, ICLR 2026, 2507.19457, `gepa-ai/gepa`) | text components (prompts); has a TerminalBench adapter that optimises Terminus's system prompt | per-module: current text + trajectory + score + **textual feedback** from a feedback function | improves on a 3-case minibatch, *then* evaluated on the full Pareto set | pool with parent links; parent sampled ∝ number of cases it is best on; merge of complementary parents |
| **ACE** (Zhang et al. 2025, ICLR 2026, 2510.04618, `ace-agent/ace`) | a playbook of bullets `[str-00001] helpful=5 harmful=0 :: …` | Generator marks which bullets helped/misled; Reflector extracts lessons; Curator emits **deltas** | deltas merged by code, not an LLM; dedup by embedding (0.9); token budget | the playbook itself; counters drive pruning |
| **DGM** (Zhang et al. 2025, 2505.22954, `jennyzzt/dgm`) | its own Python source | a stronger model reads eval logs and writes one "GitHub issue"; the agent implements it | staged: 10 tasks → 50 → 200, only top candidates promoted | every compiling variant; parent ∝ sigmoid(score) / (1 + children) |
| **SICA** (Robeyns et al. 2025, 2504.15228) | its own source | archive scores | best utility U = 0.5·score + 0.25·cost + 0.25·time | archive; best member is the next meta-agent |
| **auto-harness** (`neosigmaai/auto-harness`) | `agent/agent.py` + `learnings.md` | train traces only (test traces never written to disk) | regression suite ≥ 80% **and** test mean ≥ best so far; newly-fixed tasks are **promoted into the regression suite** | `results.tsv` |
| **Hermes** (local, `agent/background_review.py`) | skills, memory | forked review after each turn | prompt rules only (protected skills, do-not-capture list) | curator consolidates skills |
| **Prime Agent** (local, `/refine`) | notes, memory, skills, subagent roles | a full agent turn of review | model judgement + rollback | `[RSI]` commits |
| **jcode** (local, `selfdev`) | its own Rust source | the developer session | human release | git |
| **superpowers** (local, `writing-skills/references/CLAUDE_MD_TESTING.md`) | skill / CLAUDE.md wording | — | **pressure scenarios**: variants tested on whether the agent actually consults the skill under time pressure, sunk cost, authority | — |

## 2. Numbers worth knowing

- **Cost of the heavy end:** DGM ~$22,000 and ~2 weeks per SWE-bench run; SICA
  ~$7,000 for 15 iterations; Meta-Harness TB2 ~$500 *per iteration* on Opus.
  Prompt-level optimisers are 2–3 orders cheaper: GEPA $67–86 per benchmark†,
  ACE offline 357 rollouts vs GEPA's 1,434 on AppWorld.
- **Gains:** DGM SWE-bench Verified 20.0 → 50.0; SICA 17 → 53 (50-task subset);
  AHE TB2 69.7 → 77.0 (beats Codex 71.9); Meta-Harness TB2 Opus 76.4 vs 74.7,
  Haiku 4.5 37.6 vs 35.5; Self-Harness SWE-bench Verified Qwen3.5 19.5 → 41.5;
  ACE AppWorld 42.4 → 59.4 (GEPA 46.4 on the same table).
- **Edit attribution is weak:** AHE's evolver predicted which tasks its edit
  would fix with 33.7% precision, and which it would break with 11.8%†.
  Prediction alone is not a gate; it is useful as a record to check against.
- **Weak feedback poisons:** ACE online with no labels on FiNER went −3.4.
  Self-improvement needs a real verifier signal. FreeCode's `coding` suite
  (exit code) qualifies; `judged` (LLM judge) is the weakest signal.

## 3. Failure modes the literature reports

| Failure | Where seen | FreeCode exposure |
|---|---|---|
| Overfitting to search tasks / string leakage | Meta-Harness (regex audits), Self-Harness ("may reflect benchmark-specific patterns") | §4.4 static checks + held-out split exist; suites are small (22/13 visible) |
| Evaluator in reach of the loop | AHE makes runs/, tracer, verifier, model config read-only | candidates are env-var files; `immutable` guards coding checkers. Must stay true when code edits arrive |
| Context collapse / brevity bias | ACE | v1's `replace-section` candidates are rewrites |
| Greedy stall | GEPA, DGM ablations | v1 always compares to `system.md` |
| Components interact non-additively | AHE, our run 1 (proposal 1: target 0→3, neighbour 2→0) | no attribution of which line helped |
| Infrastructure noise decides outcomes | Meta-Harness ("timeouts reflect API throughput") | run 1: 4/264 lost trials made both stages inconclusive |
| Strong evolver, weak runner | Harness-benefit paper | v1 is exactly this (Opus proposes, Haiku runs) |
| Prompt cleanups confound fixes | Meta-Harness App. A.2† | — |

## 4. What to take, ranked by value per effort

1. **Proposer reads traces, not a digest** (Meta-Harness). Give it a workdir:
   per-case transcripts of failing *and* passing trials from the baseline,
   prior candidates' text and scores, the ledger. Run the proposer as a
   FreeCode agent with read-only tools over that dir instead of one prompt.
   Caveat: the rollout log is body-free by design (OTLP); the bodies live in
   the trial's session `messages.jsonl`, which the eval runner already writes.
2. **Fix run-1's plumbing** (retry infra-failed trials, early stop when a stage
   can't pass, subscription cost label). Without it nothing reaches a verdict.
3. **Itemized prompt playbook** (ACE + AHE manifest). Candidates become deltas
   — add / edit / remove one bullet with an id — merged by code. Each bullet
   carries provenance (experiment id, evidence) and the ledger keeps per-bullet
   wins/losses. Kills whole-section rewrites.
4. **Archive + per-case frontier** (GEPA, DGM). Keep every evaluated candidate
   with its per-case scores; next run's proposer can start from a near-miss
   (run 1's proposal 2, 99 → 102). Parent choice: GEPA's "∝ cases it is best
   on" is cheap to compute from data we already store.
5. **Cheap-first staging** (GEPA minibatch, DGM 10 → 50 → 200). Score a
   candidate on its target cases + a few neighbours first; only survivors pay
   for the full visible split.
6. **Regression-suite promotion** (auto-harness). A case a kept change newly
   fixed joins a must-not-regress set.
7. **Second target: tool descriptions, then skills / memory** (AHE ablation:
   prompt is the weakest lever). Needs a `FREECODE_TOOL_DESC_FILE`-style hook.
8. **Adherence metrics** (harness-benefit paper, superpowers pressure tests).
   For every kept bullet/skill, count whether the run behaves as it says
   (skill loaded, tool chosen). A rule the model never follows is dead weight.
9. **Harder / bigger eval set.** Haiku failed 3 of 35 visible cases: the
   proposer had almost nothing to learn from. Harvest real-session failures
   (`freecode eval add`) and use the session pathology fold to find them.
10. **Code self-edits last** (DGM, SICA, jcode). Costs and blast radius are
    orders larger; only once 1–9 have shown the gate makes good calls. `night`
    + worktree + envelope is the natural sandbox when it comes.

**Not taking:** self-proposal by the runner model (Self-Harness, ACE use one
model for every role) — FreeCode's evolver/runner split is deliberate, and the
harness-benefit paper says evolver strength matters little (≤3.1 pp spread),
so a cheaper proposer is fine if budget is tight. Per-turn background review
(Hermes) — memory extraction already covers per-user learning.

## 5. Open questions this raises for the roadmap

- Is Haiku the right runner to optimise for? Haiku-class gains on SWE-style
  tasks were small (2.4 pp) but large on skills (15.1 pp). Optimising on Haiku
  and confirming on the daily model (v1 §7) stays essential.
- With 22 + 13 visible cases × 3 trials, can a per-case Pareto frontier be told
  apart from noise? GEPA's sets are 100s of instances. Probably fold trials
  into a per-case pass rate and require a case-level margin.
- Who curates the playbook as it grows (ACE's token budget, Hermes's curator)?

## Sources

- Meta-Harness: https://arxiv.org/abs/2603.28052 · https://github.com/stanford-iris-lab/meta-harness · https://yoonholee.com/meta-harness/
- AHE: https://arxiv.org/abs/2604.25850
- Self-Harness: https://arxiv.org/abs/2606.09498
- Harness Updating Is Not Harness Benefit: https://arxiv.org/abs/2605.30621
- GEPA: https://arxiv.org/abs/2507.19457 · https://github.com/gepa-ai/gepa
- ACE: https://arxiv.org/abs/2510.04618 · https://github.com/ace-agent/ace
- DGM: https://arxiv.org/abs/2505.22954
- SICA: https://arxiv.org/abs/2504.15228
- auto-harness: https://github.com/neosigmaai/auto-harness
- Survey: Lilian Weng, "Harness Engineering for Self-Improvement" (2026-07-04), https://lilianweng.github.io/posts/2026-07-04-harness/
- Local clones (`~/Projects/githubProjects`): hermes-agent, agents/prime-agent, jcode, superpowers
