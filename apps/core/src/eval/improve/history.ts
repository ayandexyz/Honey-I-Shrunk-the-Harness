// =============================================================================
// Per-rule history, folded from the ledger: what each playbook rule has been
// through and how long since it last won. No store of its own: every
// experiment `eval improve` scored already carries its `playbookDelta`.
// Spec: docs/specs/2026-12-22-prompt-playbook.md §4
// =============================================================================

import { parsePlaybook } from "../../session/playbook.js";
import type { ExperimentRecord } from "../experiments.js";

export interface RuleEvent {
  experiment: string;
  ranAt: string;
  run?: string;
  op: "add" | "edit" | "remove";
  verdict: ExperimentRecord["verdict"];
}

export interface RuleHistory {
  id: string;
  /** The rule's text in the playbook now; undefined once removed (or never kept). */
  text?: string;
  events: RuleEvent[];
  /** When a change to it was last kept. */
  lastKept?: string;
  /** `eval improve` runs since then (or ever, if never kept) that did not keep a change to it. */
  runsSinceKept: number;
}

/** Every rule in the playbook or the ledger, playbook order first, then removed ones by id. */
export function ruleHistory(ledger: readonly ExperimentRecord[], playbookMd: string): RuleHistory[] {
  const live = parsePlaybook(playbookMd).rules;
  const byId = new Map<string, RuleEvent[]>();
  for (const r of ledger) {
    if (!r.playbookDelta) continue;
    // Every add in one run is scored against the same playbook, so all of
    // them carry the same next id. An add only belongs to that rule if it is
    // the one that became it: kept, or the live rule's own text (a survivor
    // applied but not marked yet). The others were proposals, not history.
    const d = r.playbookDelta;
    const liveText = live.find((x) => x.id === d.id)?.text;
    if (d.op === "add" && r.verdict !== "kept" && (liveText === undefined || d.text !== liveText)) continue;
    const e: RuleEvent = { experiment: r.id, ranAt: r.ranAt, op: r.playbookDelta.op, verdict: r.verdict, ...(r.improveRun ? { run: r.improveRun } : {}) };
    byId.set(r.playbookDelta.id, [...(byId.get(r.playbookDelta.id) ?? []), e]);
  }
  // When each `eval improve` run started: its earliest ledger entry.
  const runStart = new Map<string, string>();
  for (const r of ledger) {
    if (!r.improveRun) continue;
    const seen = runStart.get(r.improveRun);
    if (seen === undefined || r.ranAt < seen) runStart.set(r.improveRun, r.ranAt);
  }
  const ids = [...live.map((r) => r.id), ...[...byId.keys()].filter((id) => !live.some((r) => r.id === id)).sort()];
  return ids.map((id) => {
    const events = (byId.get(id) ?? []).sort((a, b) => a.ranAt.localeCompare(b.ranAt));
    const kept = events.filter((e) => e.verdict === "kept").at(-1);
    const runsSinceKept = [...runStart].filter(([run, start]) => !kept || (run !== kept.run && start > kept.ranAt)).length;
    const text = live.find((r) => r.id === id)?.text;
    return { id, ...(text ? { text } : {}), events, ...(kept ? { lastKept: kept.ranAt } : {}), runsSinceKept };
  });
}

/** "kept 1, rejected 3; last kept 2026-12-20, 2 runs since" — one line per rule. */
export function historyLine(h: RuleHistory): string {
  const count = (v: RuleEvent["verdict"]) => h.events.filter((e) => e.verdict === v).length;
  const tally = [["kept", count("kept")], ["rejected", count("rejected")], ["open", count(null)]]
    .filter(([, n]) => n)
    .map(([k, n]) => `${k} ${n}`)
    .join(", ");
  const kept = h.lastKept ? `last kept ${h.lastKept.slice(0, 10)}, ${h.runsSinceKept} run(s) since` : `never kept by a run`;
  return `${tally || "no experiments"}; ${kept}`;
}

/** The report's table: every rule, live or removed, with what happened to it. */
export function renderHistory(history: readonly RuleHistory[]): string[] {
  if (!history.length) return ["(no rules yet)"];
  return [
    "| rule | now | history |",
    "|---|---|---|",
    ...history.map((h) => `| ${h.id} | ${h.text ? h.text.replace(/\|/g, "\\|") : "_removed_"} | ${historyLine(h)} |`),
  ];
}
