// =============================================================================
// `--proposer-mode agent`: build the workdir from the baseline, write it under
// the run dir, and hand it to the agentic proposer.
// Spec: docs/specs/2026-12-19-agentic-proposer.md §3–4
// =============================================================================

import * as os from "os";
import * as path from "path";
import type { ExperimentRecord } from "../../experiments.js";
import { baselineRecord, type BaselineRun } from "../baseline.js";
import type { ProposeResult } from "../propose.js";
import { ledgerSummary, PROPOSER_SYSTEM } from "../propose-prompt.js";
import type { PromptFiles } from "../prepare.js";
import type { ImproveDeps, ImproveOptions } from "../run.js";
import { splitSide, type SuiteSplit } from "../split.js";
import { buildWorkdir } from "./build.js";

export const WORKDIR_DIR = "workdir";

export async function proposeFromWorkdir(
  o: Pick<ImproveOptions, "model" | "trials" | "runDir" | "candidates">,
  deps: ImproveDeps,
  baseline: BaselineRun,
  splits: readonly SuiteSplit[],
  /** Already redacted of held-out ids (`run.ts`). */
  ledger: readonly ExperimentRecord[],
  prompt: PromptFiles,
): Promise<ProposeResult> {
  const ids = baseline.suites.flatMap((s) =>
    s.results.flatMap((r) => r.trials.flatMap((t) => [...(t.earlierSessionIds ?? []), ...(t.sessionId ? [t.sessionId] : [])])),
  );
  const transcripts = await deps.transcripts(ids);
  const w = buildWorkdir({
    baseline: baselineRecord(baseline, o.model, o.trials, new Date().toISOString()),
    messages: (id) => transcripts.get(id) ?? null,
    systemMd: prompt.systemMd,
    playbookMd: prompt.playbookMd,
    rules: PROPOSER_SYSTEM,
    ledgerMd: ledgerSummary(ledger),
    ledger,
    variantText: deps.variantText,
    isSearch: (suite, id) => splitSide(suite, id) === "search",
    heldOut: new Set(splits.flatMap((s) => s.heldOut)),
    homeDir: os.homedir(),
    sandboxPrefix: path.join(os.tmpdir(), "freecode-eval-"),
  });
  const workdir = path.join(o.runDir, WORKDIR_DIR);
  for (const [file, content] of w.files) deps.writeFile(path.join(workdir, file), content);
  deps.log(
    `workdir: ${w.index.length} cases, ${transcripts.size}/${ids.length} transcripts, ${w.files.size} files` +
      (w.cut.length ? `, ${w.cut.length} trial file(s) left out for size` : ""),
  );
  return deps.proposeAgent({ workdir, maxCandidates: o.candidates });
}
