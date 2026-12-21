// =============================================================================
// MiniMax Token Plan limits from `/v1/token_plan/remains`.
// Ported from omacom/omarchy@b138f8af841b95330e81515f4c502400e6f8df40: bin/omarchy-agent-usage-minimax
// Spec: docs/specs/2026-12-22-provider-usage-limits.md §5
//
// Not ported yet: the key opencode keeps in its database (upstream's
// `opencode_credential_key`); its auth.json is read.
// =============================================================================

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { getApiKey } from "../providers/config.js";
import { getJson, trustedEndpoint } from "./http.js";
import { measure } from "./measure.js";
import { LimitsError, type ProviderUsage, type UsageLimitWindow } from "./types.js";

export const GLOBAL_BASE = "https://api.minimax.io";
export const CN_BASE = "https://api.minimaxi.com";
const NAME = "MiniMax";
/** `base_resp` codes MiniMax answers a bad key with: an authentication failure, an invalid key. */
const AUTH_CODES = new Set([1004, 2049]);
/** Media models ride on allowances of their own; they are not the coding plan. */
const MEDIA_WORDS = ["video", "image", "audio", "vision"];
/** `current_*_status`: 2 exhausted, 3 unlimited. */
const EXHAUSTED = 2;
const UNLIMITED = 3;
const BAD_KEY = "MiniMax rejected the saved key. Set MINIMAX_API_KEY, or save a new key in ~/.freecode/config.json under providers.minimax.apiKey.";

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function resetAt(row: Record<string, unknown>, endKey: string, remainsKey: string, now: number): string | undefined {
  const end = num(row[endKey]);
  if (end && end > 0) return new Date(end).toISOString();
  // Without an end time MiniMax still says how long the window has left.
  const remains = num(row[remainsKey]);
  return remains && remains > 0 ? new Date(now + remains).toISOString() : undefined;
}

/** MiniMax's own status outranks the percentage: an exhausted window may keep a stale one. */
function windowUsed(row: Record<string, unknown>, percentKey: string, statusKey: string): number | undefined {
  const status = num(row[statusKey]);
  if (status === EXHAUSTED) return 1;
  if (status === UNLIMITED) return undefined;
  const remaining = num(row[percentKey]);
  return remaining === undefined ? undefined : Math.max(0, Math.min(1, 1 - remaining / 100));
}

/** Both windows unlimited with nothing allotted: a model outside the plan, not a full one. */
function notInPlan(row: Record<string, unknown>): boolean {
  return (
    num(row.current_interval_total_count) === 0 &&
    num(row.current_weekly_total_count) === 0 &&
    num(row.current_interval_status) === UNLIMITED &&
    num(row.current_weekly_status) === UNLIMITED
  );
}

export function parseMiniMaxRemains(payload: unknown, now = Date.now()): UsageLimitWindow[] {
  const rows = obj(payload)?.model_remains;
  if (!Array.isArray(rows)) throw new LimitsError("MiniMax returned no Token Plan quotas.", "Limits unavailable");
  const plan = rows.map(obj).filter((r): r is Record<string, unknown> => !!r && !notInPlan(r));
  // "general" is the language/agent quota; without it, the first non-media row.
  const general =
    plan.find((r) => r.model_name === "general") ??
    plan.find((r) => !MEDIA_WORDS.some((w) => String(r.model_name ?? "").toLowerCase().includes(w)));
  if (!general) throw new LimitsError("MiniMax returned no usable Token Plan quota.", "Limits unavailable");
  const out: UsageLimitWindow[] = [];
  const windows = [
    ["Session (5-hour)", "current_interval_remaining_percent", "current_interval_status", "end_time", "remains_time"],
    ["Weekly (7-day)", "current_weekly_remaining_percent", "current_weekly_status", "weekly_end_time", "weekly_remains_time"],
  ] as const;
  for (const [label, percentKey, statusKey, endKey, remainsKey] of windows) {
    const percent = windowUsed(general, percentKey, statusKey);
    if (percent === undefined) continue;
    const at = resetAt(general, endKey, remainsKey, now);
    out.push({ label, percent, ...(at ? { resetsAt: at } : {}) });
  }
  if (!out.length) throw new LimitsError("MiniMax returned no percentage-based Token Plan quotas.", "Limits unavailable");
  return out;
}

export interface MiniMaxKey {
  key: string;
  /** A key only answers on its own region's host. */
  base: string;
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return obj(JSON.parse(fs.readFileSync(file, "utf-8")));
  } catch {
    return undefined;
  }
}

/** A literal key saved under one of `ids` in an opencode/pi auth.json (a `$VAR` or `!command` is theirs to resolve). */
function savedKey(file: string, ids: readonly string[]): { key: string; id: string } | undefined {
  const parsed = readJson(file);
  for (const id of ids) {
    const e = obj(parsed?.[id]);
    const v = e?.key ?? e?.apiKey ?? e?.token;
    if (typeof v === "string" && v.trim() && !/^[!$]/.test(v.trim())) return { key: v.trim(), id };
  }
  return undefined;
}

const PROVIDER_IDS = ["minimax", "minimax-coding-plan", "minimax-cn", "minimax-cn-coding-plan"] as const;
const baseFor = (id: string) => (id.startsWith("minimax-cn") ? CN_BASE : GLOBAL_BASE);

/** FreeCode's key (env, then config) first, then mmx's, then opencode's or pi's. `MINIMAX_BASE_URL` moves the host. */
export function findMiniMaxKey(home = os.homedir()): MiniMaxKey | undefined {
  const override = process.env.MINIMAX_BASE_URL?.trim();
  const at = (key: string, base: string): MiniMaxKey => ({ key, base: override || base });
  for (const id of PROVIDER_IDS) {
    try {
      return at(getApiKey(id), baseFor(id));
    } catch {
      // not configured under this id
    }
  }
  const mmx = readJson(path.join(process.env.MMX_CONFIG_DIR ?? path.join(home, ".mmx"), "config.json"));
  const mmxKey = mmx?.api_key ?? mmx?.apiKey ?? obj(mmx?.oauth)?.access_token;
  if (typeof mmxKey === "string" && mmxKey.trim()) {
    const region = process.env.MINIMAX_REGION ?? mmx?.region;
    const url = mmx?.base_url ?? obj(mmx?.oauth)?.resource_url;
    return at(mmxKey.trim(), typeof url === "string" && url.trim() ? url.trim() : region === "cn" ? CN_BASE : GLOBAL_BASE);
  }
  const dataHome = process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  for (const file of [path.join(dataHome, "opencode", "auth.json"), path.join(home, ".pi", "agent", "auth.json")]) {
    const found = savedKey(file, PROVIDER_IDS);
    if (found) return at(found.key, baseFor(found.id));
  }
  return undefined;
}

export async function probeMiniMax(k: MiniMaxKey, fetchImpl?: typeof fetch): Promise<UsageLimitWindow[]> {
  const endpoint = `${k.base.replace(/\/+$/, "")}/v1/token_plan/remains`;
  if (!trustedEndpoint(endpoint)) {
    throw new LimitsError("The MiniMax endpoint must use HTTPS (plain HTTP only for loopback); the key was not sent.", "Limits unavailable");
  }
  const r = await getJson(endpoint, { Authorization: `Bearer ${k.key}` }, fetchImpl);
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) throw new LimitsError(BAD_KEY, "Sign-in required");
    if (r.status >= 300 && r.status < 400) {
      throw new LimitsError("MiniMax's quota endpoint redirected elsewhere; the key was not sent on.", "Limits unavailable");
    }
    if (r.transport) throw new LimitsError("Couldn't reach the MiniMax API. Retrying shortly.", "Offline");
    throw new LimitsError(`MiniMax's quota endpoint returned ${r.status ? `HTTP ${r.status}` : "an invalid answer"}.`, "Limits unavailable");
  }
  const code = num(obj(obj(r.json)?.base_resp)?.status_code);
  if (code !== undefined && code !== 0) {
    if (AUTH_CODES.has(code)) throw new LimitsError(BAD_KEY, "Sign-in required");
    const msg = String(obj(obj(r.json)?.base_resp)?.status_msg ?? "MiniMax rejected the quota request").slice(0, 200);
    throw new LimitsError(msg, "Limits unavailable");
  }
  return parseMiniMaxRemains(r.json);
}

export async function collectMiniMax(o: { force: boolean; fetchImpl?: typeof fetch; dir?: string; key?: MiniMaxKey }): Promise<ProviderUsage | null> {
  const k = o.key ?? findMiniMaxKey();
  if (!k) return null;
  return measure({
    id: "minimax",
    name: NAME,
    credential: `${k.base}\u0000${k.key}`,
    force: o.force,
    ...(o.dir ? { dir: o.dir } : {}),
    probe: async () => ({ limits: await probeMiniMax(k, o.fetchImpl), plan: "Token Plan" }),
  });
}
