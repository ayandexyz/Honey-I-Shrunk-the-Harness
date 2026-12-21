// =============================================================================
// One JSON GET for a limits endpoint. A bearer token never follows a redirect
// and never goes over plain HTTP to anything but loopback (Omarchy's
// `trusted_endpoint`).
// =============================================================================

export const LIMITS_TIMEOUT_MS = 10_000;

export type JsonResult =
  | { ok: true; status: number; json: unknown }
  | { ok: false; status: number; transport: boolean; retryAfter?: string };

export function trustedEndpoint(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export async function getJson(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = LIMITS_TIMEOUT_MS,
): Promise<JsonResult> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: "application/json", ...headers },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // No answer from any server: DNS, no route, a timeout, a reset.
    return { ok: false, status: 0, transport: true };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, transport: false, retryAfter: res.headers.get("retry-after") ?? undefined };
  }
  try {
    return { ok: true, status: res.status, json: await res.json() };
  } catch {
    return { ok: false, status: res.status, transport: false };
  }
}
