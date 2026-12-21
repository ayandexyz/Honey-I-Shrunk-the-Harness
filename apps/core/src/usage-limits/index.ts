// =============================================================================
// `collectUsage`: every enabled collector, in parallel, never throwing, plus
// the two renderings: jcode's `usage --json` (what the desktop parses) and
// plain lines for a person.
// Spec: docs/specs/2026-12-22-provider-usage-limits.md §3
// =============================================================================

import { collectClaude } from "./claude.js";
import { collectCodex } from "./codex.js";
import { collectMiniMax } from "./minimax.js";
import type { ProviderUsage } from "./types.js";

export type { ProviderUsage, UsageLimitWindow } from "./types.js";

type Collect = (o: { force: boolean }) => Promise<ProviderUsage | null>;

export const COLLECTORS: Record<string, Collect> = {
  claude: collectClaude,
  minimax: collectMiniMax,
  codex: collectCodex,
};

/** Signed-in providers only; one collector failing never hides the others. */
export async function collectUsage(o: { providers?: string[]; force?: boolean } = {}): Promise<ProviderUsage[]> {
  const ids = o.providers?.length ? o.providers : Object.keys(COLLECTORS);
  const unknown = ids.filter((id) => !COLLECTORS[id]);
  if (unknown.length) throw new Error(`unknown provider(s): ${unknown.join(", ")} (known: ${Object.keys(COLLECTORS).join(", ")})`);
  const results = await Promise.all(
    ids.map((id) =>
      COLLECTORS[id]({ force: o.force ?? false }).catch(
        (err: Error): ProviderUsage => ({ id, name: id, limits: [], stale: true, status: "Limits unavailable", help: err.message }),
      ),
    ),
  );
  return results.filter((r): r is ProviderUsage => r !== null);
}

/**
 * "35m", "1h 39m", "6d 8h": the `reset_in` jcode's footer prints (its own
 * `usage --json` said "3h 56m", "1d 13h"). Two units at most, rounded down,
 * so a meter never promises more time than is left.
 */
export function resetIn(resetsAt: string | undefined, now = Date.now()): string | undefined {
  const t = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(t)) return undefined;
  const min = Math.max(0, Math.floor((t - now) / 60_000));
  const [d, h, m] = [Math.floor(min / 1440), Math.floor((min % 1440) / 60), min % 60];
  if (d) return h ? `${d}d ${h}h` : `${d}d`;
  if (h) return m ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

/** jcode's `usage --json`, parsed by the desktop's `accounts::merge_usage`. */
export function toJcodeJson(usage: readonly ProviderUsage[], now = Date.now()): string {
  return JSON.stringify({
    providers: usage.map((u) => ({
      provider_name: u.name,
      limits: u.limits.map((l) => {
        const reset = resetIn(l.resetsAt, now);
        return { name: l.label, usage_percent: Math.round(l.percent * 1000) / 10, ...(reset ? { reset_in: reset } : {}) };
      }),
      extra_info: [
        ...(u.plan ? [["Plan", u.plan]] : []),
        ...(u.fetchedAt ? [["Checked", u.fetchedAt]] : []),
      ],
      ...(u.stale && u.help ? { error: u.status ? `${u.status}: ${u.help}` : u.help } : {}),
    })),
  });
}

export function renderUsage(usage: readonly ProviderUsage[], now = Date.now()): string {
  if (!usage.length) return "No subscription signed in (Claude, MiniMax or ChatGPT).";
  return usage
    .map((u) => {
      const head = `${u.name}${u.plan ? ` · ${u.plan}` : ""}${u.stale ? "  (stale)" : ""}`;
      const rows = u.limits.map((l) => {
        const reset = resetIn(l.resetsAt, now);
        return `  ${l.label.padEnd(18)} ${`${Math.round(l.percent * 100)}%`.padStart(4)}${reset ? `  resets in ${reset}` : ""}`;
      });
      const why = u.stale && u.help ? [`  ${u.status ? `${u.status}: ` : ""}${u.help}`] : [];
      return [head, ...(rows.length ? rows : ["  no limits yet"]), ...why].join("\n");
    })
    .join("\n\n");
}
