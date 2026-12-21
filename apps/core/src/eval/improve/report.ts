// =============================================================================
// `eval improve` → report.md. Pure.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §7
//
// Needs-you first, even when empty: a section that vanishes reads the same as
// one a bug dropped (the night report's rule). Held-out results are totals;
// the per-case tables are in the saved `eval ab` reports.
// =============================================================================

import type { StageVerdict } from "./acceptance.js";
import { candidateText, describeDelta } from "./candidate.js";
import { renderHistory } from "./history.js";
import { checkManifest, renderManifest } from "./manifest.js";
import type { ImproveResult } from "./run.js";
import type { CandidateOutcome } from "./score.js";

const usd = (n: number | undefined) => (n === undefined ? "unknown" : `$${n.toFixed(2)}`);

function stageLine(name: string, v: StageVerdict | undefined): string {
  if (!v) return `- ${name}: not run`;
  const cost =
    v.costBasis === "usd"
      ? `cost ${usd(v.baselineCostUsd)} → ${usd(v.candidateCostUsd)}`
      : `tokens ${v.baselineTokens} → ${v.candidateTokens}`;
  return `- ${name}: ${v.pass ? "pass" : "fail"}${v.win === "turns" ? " on turns" : ""}, ${v.reason} (passes ${v.baselinePassed} → ${v.candidatePassed}, turns ${v.baselineTurns} → ${v.candidateTurns}, ${cost})`;
}

function candidateBlock(o: CandidateOutcome): string {
  const c = o.candidate;
  return [
    `### #${o.n} ${o.status}${o.reason ? ` — ${o.reason}` : ""}`,
    "",
    `- hypothesis: ${c.hypothesis}`,
    `- delta: ${describeDelta(c)}; evidence: ${c.evidence.join(", ")}`,
    ...(o.variantPath ? [`- variant: \`${o.variantPath}\``] : []),
    stageLine("search", o.search),
    stageLine("held-out", o.heldOut),
    ...(c.manifest ? renderManifest(c.manifest, o.searchMoves && checkManifest(c.manifest, o.searchMoves)) : []),
    `- spent: ${o.trials} trials, ${usd(o.spentUsd)}`,
    "",
    "```",
    candidateText(c).trim() || "(removes the rule)",
    "```",
  ].join("\n");
}

function budgetLine(r: ImproveResult): string {
  const b = r.budget;
  const limits = [
    ...(b.maxUsd !== undefined ? [`$${b.maxUsd}`] : []),
    ...(b.maxTrials !== undefined ? [`${b.maxTrials} trials`] : []),
  ].join(" and ");
  const dollars = b.unpriced ? (b.maxUsd !== undefined ? `≥${usd(b.spentUsd)}` : "cost unknown (unpriced)") : usd(b.spentUsd);
  return `budget ${limits}; spent ${b.trials} trials, ${dollars}`;
}

export function renderReport(r: ImproveResult): string {
  const o = r.options;
  const survived = r.outcomes.filter((x) => x.status === "survived" || (x.status === "budget" && x.search?.pass));
  const lines = [
    `# eval improve ${o.runId}`,
    "",
    `${o.suites.join(", ")} on ${o.model}, ${o.trials} trials per side; ${budgetLine(r)}` +
      ` (baseline ${usd(r.baselineCostUsd)}, proposer ${usd(r.proposerCostUsd)})`,
    ...(r.stopped ? ["", `**Stopped:** ${r.stopped}`] : []),
    "",
    "## Needs you",
    "",
    ...(survived.length
      ? survived.map(
          (x) =>
            `- #${x.n} ${x.status === "survived" ? "survived both stages" : "passed search, held-out not run"}: ` +
            `confirm with \`eval ab\` on your daily model, then \`freecode eval playbook apply <its ledger id>\` (it writes \`${x.variantPath}\`'s rule into playbook.md exactly as scored) and mark its ledger entries kept.`,
        )
      : ["Nothing: no candidate survived."]),
    "",
    "## Split",
    "",
    ...r.splits.map(
      (s) => `- ${s.suite}: ${s.search.length} search, ${s.heldOut.length} held-out, ${s.quarantined.length} quarantined`,
    ),
    "",
    `## Candidates (${r.outcomes.length}; ${r.failing} failing and ${r.slow} slow search cases shown to the proposer)`,
    "",
    ...(r.proposeErrors.length ? ["Proposer output dropped:", ...r.proposeErrors.map((e) => `- ${e}`), ""] : []),
    ...r.outcomes.map(candidateBlock),
    ...(r.playbook ? ["", "## Playbook rules", "", ...renderHistory(r.playbook)] : []),
  ];
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}
