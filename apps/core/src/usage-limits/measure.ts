// =============================================================================
// Cache → probe → last good: the one flow every collector shares
// (Omarchy's `collect_limits`, per provider there, once here).
// =============================================================================

import { cacheFile, elapsedToZero, readCache, REUSE_MS, writeCache } from "./cache.js";
import { LimitsError, type Measured, type ProviderUsage } from "./types.js";

/**
 * Anthropic rate-limits its usage endpoint readily: a refused re-check of
 * numbers this recent still describes the account (Omarchy's
 * `CURRENT_ENOUGH_SECONDS`), so they are not reported as stale.
 */
export const CURRENT_ENOUGH_MS = 15 * 60_000;
export const RATE_LIMITED = "Rate limited";

export interface MeasureOptions {
  id: string;
  name: string;
  /** What the cache is keyed by: credential plus host. Never stored. */
  credential: string;
  force: boolean;
  probe: () => Promise<Measured>;
  now?: () => number;
  dir?: string;
}

export async function measure(o: MeasureOptions): Promise<ProviderUsage> {
  const now = o.now ?? Date.now;
  const file = cacheFile(o.id, o.credential, o.dir);
  const cached = readCache(file);
  const base = { id: o.id, name: o.name };
  const shown = (stale: boolean, extra: Partial<ProviderUsage> = {}): ProviderUsage => ({
    ...base,
    ...(cached?.plan ? { plan: cached.plan } : {}),
    limits: cached ? elapsedToZero(cached.limits, now()) : [],
    ...(cached ? { fetchedAt: new Date(cached.fetchedAt).toISOString() } : {}),
    stale,
    ...extra,
  });

  if (cached && !o.force && now() - cached.fetchedAt < REUSE_MS) return shown(false);

  try {
    const m = await o.probe();
    const fetchedAt = now();
    writeCache(file, { ...m, fetchedAt });
    return { ...base, ...(m.plan ? { plan: m.plan } : {}), limits: m.limits, fetchedAt: new Date(fetchedAt).toISOString(), stale: false };
  } catch (err) {
    if (!(err instanceof LimitsError)) throw err;
    const current = err.status === RATE_LIMITED && cached !== undefined && now() - cached.fetchedAt < CURRENT_ENOUGH_MS;
    return shown(!current, current ? {} : { status: err.status, help: err.message });
  }
}

/** A provider signed in somewhere but with no usable token right now: last good, stale, and why. */
export function lapsed(o: Omit<MeasureOptions, "probe" | "force">, status: string, help: string): Promise<ProviderUsage> {
  return measure({ ...o, force: true, probe: async () => Promise.reject(new LimitsError(help, status)) });
}
