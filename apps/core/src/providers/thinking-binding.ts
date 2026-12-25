// =============================================================================
// Preserved thinking: degrade, never fail, when a replayed block's prefix moved.
//
// Since Opus 5.5 / Fable 5.1 a thinking block's signature binds it to every
// byte before it (system, tools, earlier messages). Accounts created on or
// after 2026-08-31 get a 400 when a replayed block's prefix changed. The loop
// keeps replayed blocks in an append-only, in-memory history (`agent/types.ts`
// `reasoning` part), but a mid-run tool-set change or a model switch still
// moves the prefix — so every request that replays a block opts into
// `drop_block`: the API drops the stale blocks and answers, instead of failing
// the turn. A request that replays none is sent untouched.
//
// The AI SDK has no field for `block_binding`, hence the fetch layer. Only the
// first-party `anthropic` entry gets this wrapper: an Anthropic-compatible
// endpoint (MiniMax, …) may reject an unknown beta or field.
// =============================================================================

export const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";

type Block = { type?: unknown };
type Body = {
  messages?: Array<{ content?: unknown }>;
  thinking?: Record<string, unknown>;
};

function replaysThinking(body: Body): boolean {
  return (body.messages ?? []).some(
    (m) =>
      Array.isArray(m.content) &&
      (m.content as Block[]).some((b) => b?.type === "thinking" || b?.type === "redacted_thinking"),
  );
}

/** The request body and headers with `drop_block` set, or `undefined` to send as is. */
export function withThinkingBinding(
  bodyText: string,
  headers: Headers,
): { body: string; headers: Headers } | undefined {
  let body: Body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return undefined;
  }
  if (!replaysThinking(body)) return undefined;
  // Omitted `thinking` already means adaptive on every model that writes
  // replayable blocks; an explicit one keeps its own type and display.
  body.thinking = {
    ...(body.thinking ?? { type: "adaptive" }),
    block_binding: { prefix_mismatch_behavior: "drop_block" },
  };
  const out = new Headers(headers);
  const betas = (out.get("anthropic-beta") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!betas.includes(THINKING_BINDING_BETA)) betas.push(THINKING_BINDING_BETA);
  out.set("anthropic-beta", betas.join(","));
  return { body: JSON.stringify(body), headers: out };
}

export function createThinkingBindingFetch(inner: typeof fetch): typeof fetch {
  return async function thinkingBindingFetch(input, init) {
    if (typeof init?.body !== "string") return inner(input, init);
    const next = withThinkingBinding(init.body, new Headers(init.headers));
    return inner(input, next ? { ...init, ...next } : init);
  };
}
