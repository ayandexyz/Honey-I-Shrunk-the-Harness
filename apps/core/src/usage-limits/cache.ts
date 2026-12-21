// =============================================================================
// The last good limits per credential, so a failed check shows the last
// windows marked stale instead of nothing (Omarchy's `LimitsCache`), and a
// footer that polls often does not become a request per poll.
// Spec: docs/specs/2026-12-22-provider-usage-limits.md §3.1, §9 Q4
// =============================================================================

import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { Measured, UsageLimitWindow } from "./types.js";

/** A check younger than this is reused unless `--force`. */
export const REUSE_MS = 5 * 60_000;

export interface Cached extends Measured {
  /** ms since epoch. */
  fetchedAt: number;
}

export function cacheDir(): string {
  return process.env.FREECODE_USAGE_LIMITS_DIR ?? path.join(os.homedir(), ".freecode", "usage-limits");
}

/**
 * Keyed by provider and a hash of the credential and host it signs in to:
 * another key, or the same key in another region, never shows this one's
 * allowance. The credential itself is never written.
 */
export function cacheFile(id: string, credential: string, dir = cacheDir()): string {
  const digest = createHash("sha256").update(credential).digest("hex").slice(0, 16);
  return path.join(dir, `${id}-${digest}.json`);
}

export function readCache(file: string): Cached | undefined {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf-8")) as Partial<Cached>;
    if (typeof v.fetchedAt !== "number" || !Array.isArray(v.limits)) return undefined;
    return { fetchedAt: v.fetchedAt, limits: v.limits, ...(v.plan ? { plan: v.plan } : {}) };
  } catch {
    return undefined;
  }
}

export function writeCache(file: string, value: Cached): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** A window whose reset has passed restarted at zero; showing its old share would be wrong. */
export function elapsedToZero(limits: readonly UsageLimitWindow[], now = Date.now()): UsageLimitWindow[] {
  return limits.map((l) => {
    const reset = l.resetsAt ? Date.parse(l.resetsAt) : NaN;
    return Number.isFinite(reset) && reset <= now ? { label: l.label, percent: 0 } : l;
  });
}
