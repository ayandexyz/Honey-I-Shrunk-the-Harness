// =============================================================================
// Codex (ChatGPT) limits from the ChatGPT backend's usage endpoint.
// Ported from omacom/omarchy@b138f8af841b95330e81515f4c502400e6f8df40: bin/omarchy-agent-usage-codex
// Spec: docs/specs/2026-12-22-provider-usage-limits.md §5, §9 Q1
//
// Upstream asks a spawned `codex app-server` (`account/rateLimits/read`),
// which needs the Codex CLI installed. FreeCode has its own ChatGPT login,
// and `wham/usage` answers it with the same windows (checked 2026-12-22: 3%
// of a 720h window, resetting 2027-01-02T05:30:34Z, exactly what upstream's
// collector recorded for the account). Ported: window labels and the
// general-limit-first order. The token is FreeCode's own and never Codex's
// (`~/.codex/auth.json` is never read), so refreshing it here signs nothing
// else out.
// =============================================================================

import { readOpenAIOAuth } from "../providers/auth-store.js";
import { getOpenAILogin, OPENAI_OAUTH } from "../providers/openai-oauth.js";
import { getJson } from "./http.js";
import { measure } from "./measure.js";
import { LimitsError, type ProviderUsage, type UsageLimitWindow } from "./types.js";

export const CODEX_USAGE_ENDPOINT = "https://chatgpt.com/backend-api/wham/usage";
const NAME = "OpenAI (ChatGPT)";

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** Upstream's `limit_window` labels: a week by name, whole hours as "5h window". */
export function windowLabel(minutes: number | undefined): string {
  if (minutes === 10080) return "Weekly (7-day)";
  if (minutes && minutes % 60 === 0) return `${minutes / 60}h window`;
  if (minutes) return `${minutes}m window`;
  return "Limit";
}

function window(w: unknown): UsageLimitWindow | undefined {
  const o = obj(w);
  const used = num(o?.used_percent);
  if (!o || used === undefined) return undefined;
  const seconds = num(o.limit_window_seconds);
  const reset = num(o.reset_at);
  return {
    label: windowLabel(seconds === undefined ? undefined : Math.round(seconds / 60)),
    percent: Math.max(0, Math.min(1, used / 100)),
    ...(reset && reset > 0 ? { resetsAt: new Date(reset * 1000).toISOString() } : {}),
  };
}

export function parseCodexUsage(payload: unknown): { limits: UsageLimitWindow[]; plan?: string } {
  const p = obj(payload) ?? {};
  const rl = obj(p.rate_limit);
  const limits = [window(rl?.primary_window), window(rl?.secondary_window)].filter((w): w is UsageLimitWindow => !!w);
  const plan = typeof p.plan_type === "string" && p.plan_type ? p.plan_type[0].toUpperCase() + p.plan_type.slice(1) : undefined;
  return { limits, ...(plan ? { plan } : {}) };
}

export async function probeCodex(fetchImpl?: typeof fetch): Promise<{ limits: UsageLimitWindow[]; plan?: string }> {
  let login;
  try {
    login = await getOpenAILogin();
  } catch (err) {
    throw new LimitsError(`The ChatGPT sign-in could not be refreshed (${(err as Error).message}). Run \`freecode auth login openai\`.`, "Sign-in required");
  }
  const r = await getJson(
    CODEX_USAGE_ENDPOINT,
    { Authorization: `Bearer ${login.access_token}`, "chatgpt-account-id": login.account_id, originator: OPENAI_OAUTH.originator },
    fetchImpl,
  );
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) throw new LimitsError("ChatGPT refused the sign-in. Run `freecode auth login openai`.", "Sign-in required");
    if (r.transport) throw new LimitsError("Couldn't reach ChatGPT's usage endpoint. Retrying shortly.", "Offline");
    throw new LimitsError(`ChatGPT's usage endpoint returned ${r.status ? `HTTP ${r.status}` : "an invalid answer"}.`, "Limits unavailable");
  }
  const parsed = parseCodexUsage(r.json);
  if (!parsed.limits.length) throw new LimitsError("ChatGPT's usage endpoint answered without rate limits.", "Limits unavailable");
  return parsed;
}

export async function collectCodex(o: { force: boolean; fetchImpl?: typeof fetch; dir?: string }): Promise<ProviderUsage | null> {
  const stored = readOpenAIOAuth();
  if (!stored) return null;
  return measure({
    id: "codex",
    name: NAME,
    credential: stored.account_id,
    force: o.force,
    ...(o.dir ? { dir: o.dir } : {}),
    probe: () => probeCodex(o.fetchImpl),
  });
}
