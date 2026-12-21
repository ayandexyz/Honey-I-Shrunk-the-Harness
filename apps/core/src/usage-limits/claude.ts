// =============================================================================
// Claude subscription limits from Anthropic's OAuth usage endpoint.
// Ported from omacom/omarchy@b138f8af841b95330e81515f4c502400e6f8df40: bin/omarchy-agent-usage-claude
// Spec: docs/specs/2026-12-22-provider-usage-limits.md §5
//
// Read-only on purpose: a usage check never imports a login or refreshes a
// token. Anthropic rotates refresh tokens, so a background refresh here could
// sign Claude Code (or FreeCode's own daemon) out. Upstream holds the same
// line: "only the Claude Code CLI can mint one". A lapsed token shows the
// last good limits, stale, until something that owns the login refreshes it.
// =============================================================================

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { AUTH_FILE, CLAUDE_CODE_CREDENTIALS_FILE, readAnthropicOAuth } from "../providers/auth-store.js";
import { getJson } from "./http.js";
import { lapsed, measure, RATE_LIMITED } from "./measure.js";
import { LimitsError, type ProviderUsage, type UsageLimitWindow } from "./types.js";

export const CLAUDE_USAGE_ENDPOINT = "https://api.anthropic.com/api/oauth/usage";
const NAME = "Anthropic (Claude)";
/** A token this close to expiry would die mid-request. */
const EXPIRY_MARGIN_MS = 60_000;

/**
 * Every utilization this endpoint answers is a percentage (Claude Code's own
 * /usage renders `${Math.floor(utilization)}% used`), so 0.6 is 0.6%, not 60%.
 */
export function utilization(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim().replace("%", ""));
  return Number.isFinite(n) && n >= 0 ? Math.min(1, n / 100) : undefined;
}

export function resetAt(value: unknown): string | undefined {
  const raw = String(value ?? "").trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : raw;
}

/** "weekly_scoped" → "Weekly": settled here, since "Opus 5 (1M context)" would read as a 1-minute window. */
function scopedWindow(kind: string): string {
  const k = kind.toLowerCase();
  if (k.includes("month")) return "Monthly";
  if (k.includes("week") || k.includes("day")) return "Weekly";
  if (k.includes("hour") || k.includes("session")) return "Session";
  return "";
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** `{ key: value }` when there is a value, else nothing to spread. */
const field = <K extends string>(key: K, value: string | undefined) => (value ? ({ [key]: value } as Record<K, string>) : {});

export function parseClaudeUsage(payload: unknown): UsageLimitWindow[] {
  const p = obj(payload) ?? {};
  const out: UsageLimitWindow[] = [];
  // The account's week is `seven_day` ("Current week (all models)" in Claude
  // Code); `seven_day_oauth_apps` is a side bucket, never the weekly limit.
  for (const [key, label] of [["five_hour", "Session (5-hour)"], ["seven_day", "Weekly (7-day)"]] as const) {
    const bucket = obj(p[key]);
    const percent = bucket && utilization(bucket.utilization);
    if (bucket && percent !== undefined) out.push({ label, percent, ...field("resetsAt", resetAt(bucket.resets_at)) });
  }
  // A model-scoped allowance appears only in `limits[]` (the legacy
  // `seven_day_opus`-style keys stay null), keyed by model and window together.
  const seen = new Set<string>();
  for (const entry of Array.isArray(p.limits) ? p.limits : []) {
    const e = obj(entry);
    const model = obj(obj(e?.scope)?.model);
    const name = String(model?.display_name ?? model?.id ?? "").trim();
    const kind = String(e?.kind ?? "").trim();
    const percent = utilization(e?.percent);
    if (!e || !name || percent === undefined || seen.has(`${name}\u0000${kind}`)) continue;
    seen.add(`${name}\u0000${kind}`);
    const window = scopedWindow(kind);
    out.push({ label: window ? `${name} ${window}` : name, percent, ...field("resetsAt", resetAt(e.resets_at)) });
  }
  return out;
}


export interface ClaudeLogin {
  token?: string;
  /** Stable across token refreshes: the cache key. */
  account: string;
  plan?: string;
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    return obj(JSON.parse(fs.readFileSync(file, "utf-8")));
  } catch {
    return undefined;
  }
}

/** "pro" → "Pro", "default_claude_max_20x" → "Max 20x". */
function planLabel(subscription: unknown, tier: unknown): string | undefined {
  const m = /max_(\d+x)/.exec(String(tier ?? ""));
  if (m) return `Max ${m[1]}`;
  const s = String(subscription ?? "").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : undefined;
}

/** FreeCode's own login first, then Claude Code's file; never written, never refreshed. */
export function findClaudeLogins(o: { now?: number; authFile?: string; claudeCodeFile?: string; claudeJson?: string } = {}): ClaudeLogin[] {
  const now = o.now ?? Date.now();
  const live = (expiresAt: unknown) => typeof expiresAt === "number" && expiresAt - now > EXPIRY_MARGIN_MS;
  const logins: ClaudeLogin[] = [];
  const own = readAnthropicOAuth(o.authFile ?? AUTH_FILE);
  if (own) logins.push({ account: "freecode", ...(live(own.expires_at) ? { token: own.access_token } : {}) });
  const cc = obj(readJson(o.claudeCodeFile ?? CLAUDE_CODE_CREDENTIALS_FILE)?.claudeAiOauth);
  if (cc && typeof cc.accessToken === "string") {
    const uuid = obj(readJson(o.claudeJson ?? path.join(os.homedir(), ".claude.json"))?.oauthAccount)?.accountUuid;
    logins.push({
      account: `claude-code:${typeof uuid === "string" ? uuid : ""}`,
      ...(live(cc.expiresAt) ? { token: cc.accessToken } : {}),
      ...field("plan", planLabel(cc.subscriptionType, cc.rateLimitTier)),
    });
  }
  return logins;
}


export async function probeClaude(token: string, fetchImpl?: typeof fetch): Promise<UsageLimitWindow[]> {
  const r = await getJson(CLAUDE_USAGE_ENDPOINT, { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" }, fetchImpl);
  if (!r.ok) {
    if (r.status === 429) {
      throw new LimitsError(
        `Anthropic's usage endpoint is rate limiting checks right now${r.retryAfter ? ` (retry after ${r.retryAfter}s)` : ""}.`,
        RATE_LIMITED,
      );
    }
    if (r.status === 401 || r.status === 403) {
      throw new LimitsError("Anthropic refused the sign-in. Sign in to Claude Code again, or run `freecode auth login anthropic`.", "Sign-in required");
    }
    if (r.transport) throw new LimitsError("Couldn't reach Anthropic's usage endpoint. Retrying shortly.", "Offline");
    throw new LimitsError(`Anthropic's usage endpoint returned ${r.status ? `HTTP ${r.status}` : "an invalid answer"}.`, "Limits unavailable");
  }
  const limits = parseClaudeUsage(r.json);
  if (!limits.length) throw new LimitsError("Anthropic's usage endpoint returned no limits.", "Limits unavailable");
  return limits;
}

export async function collectClaude(o: { force: boolean; fetchImpl?: typeof fetch; dir?: string; logins?: ClaudeLogin[] }): Promise<ProviderUsage | null> {
  const logins = o.logins ?? findClaudeLogins();
  if (!logins.length) return null;
  const login = logins.find((l) => l.token) ?? logins[0];
  const base = { id: "claude", name: NAME, credential: login.account, ...(o.dir ? { dir: o.dir } : {}) };
  if (!login.token) {
    return lapsed(base, "Limits paused", "The Claude sign-in has lapsed. Start Claude Code (or run FreeCode on Anthropic) to refresh it; signing in again is not needed.");
  }
  const token = login.token;
  return measure({
    ...base,
    force: o.force,
    probe: async () => ({ limits: await probeClaude(token, o.fetchImpl), ...field("plan", login.plan) }),
  });
}
