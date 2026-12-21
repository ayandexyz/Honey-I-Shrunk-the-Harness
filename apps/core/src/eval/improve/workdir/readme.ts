// =============================================================================
// The workdir's README: the first file the proposer reads. Layout, an index of
// the cases worth reading, and the rules it is held to.
// Spec: docs/specs/2026-12-19-agentic-proposer.md §3–4
// =============================================================================

import type { CaseIndexRow } from "./build.js";

export function renderReadme(o: { rules: string; index: readonly CaseIndexRow[]; cut: readonly string[]; prior: number }): string {
  // Cited as `case:<id>`, without the suite: the folder path invited `case:<suite>/<id>`.
  const row = (r: CaseIndexRow) =>
    `| ${r.path} | case:${r.path.split("/").pop()} | ${r.kind} | ${r.passed}/${r.ran} | ${r.meanTurns.toFixed(1)} |`;
  return [
    "# Workdir for proposing system-prompt changes",
    "Everything here is read-only evidence from the current prompt's baseline run.",
    [
      "- `system.md`: the rest of the system prompt, context only: you cannot change it.",
      "- `playbook.md`: the learned rules, with ids: what your changes add to, edit or remove.",
      "- `ledger.md`: changes already tried, with their verdicts.",
      "- `cases/<suite>/<id>/case.md`: a case's prompt, what it checks, fixture files, and each trial's outcome.",
      "- `cases/<suite>/<id>/trial-<n>.md`: one trial's full transcript, tool calls and results included.",
      `- \`prior/<id>.md\`: ${o.prior} earlier experiments: the text tried and how each case moved.`,
    ].join("\n"),
    "Read transcripts before proposing. A rule should explain what you saw the agent do, in more than one case.",
    "## Cases",
    o.index.length
      ? ["| case | cite as | why it is here | passed | mean turns |", "|---|---|---|---|---|", ...o.index.map(row)].join("\n")
      : "(none failed and none was slow)",
    ...(o.cut.length ? [`## Left out for size\n\n${o.cut.map((p) => `- ${p}`).join("\n")}`] : []),
    "## Rules and reply format",
    o.rules,
    "## Manifest",
    [
      "Every change carries a \"manifest\" object INSIDE its own candidate object, as its last field. The whole reply has this shape:",
      '{"candidates":[{"hypothesis":"…","pattern":"…","evidence":["case:<id>","case:<id>"],"delta":{"op":"add","text":"…"},"manifest":{"rootCause":"one sentence","targets":["case:<id>"],"atRisk":["case:<id>"],"readFiles":["cases/<suite>/<id>/trial-<n>.md"]}}]}',
      "- evidence, targets and atRisk name cases as `case:<id>`, the folder name without the suite (the \"cite as\" column above).",
      "- targets: cases you predict it fixes or makes faster. atRisk: cases it might break. Only case ids that appear in this directory.",
      "- readFiles: the files your proposal rests on. Cite only files you actually read.",
      "Your predictions are checked against the results and reported. They never decide whether a change is kept, so predict honestly.",
    ].join("\n"),
  ].join("\n\n");
}
