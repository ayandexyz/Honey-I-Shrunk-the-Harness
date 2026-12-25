import test from "node:test";
import assert from "node:assert/strict";
import { generateText } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { buildGenerateOptions, thinkingDisplay } from "./generic-provider.js";
import { resolveCatalogue } from "./catalogue.js";

const anthropic = { id: "anthropic" };

test("Claude 5 models that always think ask for a summarized display", () => {
  for (const m of ["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-sonnet-5", "claude-haiku-5-5", "claude-fable-5-1", "claude-mythos-5-1"]) {
    assert.equal(thinkingDisplay(anthropic, m), "summarized", m);
  }
});

test("models that think only when asked are left alone, as are other providers", () => {
  for (const m of ["claude-opus-4-8", "claude-opus-4-7", "claude-sonnet-4-6", "claude-haiku-4-5", "claude-opus-50", undefined]) {
    assert.equal(thinkingDisplay(anthropic, m), undefined, String(m));
  }
  assert.equal(thinkingDisplay({ id: "minimax" }, "claude-opus-5-5"), undefined);
});

test("FREECODE_THINKING_DISPLAY=omitted restores the API default", () => {
  process.env.FREECODE_THINKING_DISPLAY = "omitted";
  try {
    assert.equal(thinkingDisplay(anthropic, "claude-opus-5-5"), undefined);
  } finally {
    delete process.env.FREECODE_THINKING_DISPLAY;
  }
});

test("the request carries adaptive + summarized next to the effort (real @ai-sdk/anthropic)", async () => {
  const entry = resolveCatalogue().find((e) => e.id === "anthropic")!;
  let body: any;
  const sdk = createAnthropic({
    apiKey: "test",
    fetch: (async (_u: unknown, init: { body: string }) => {
      body = JSON.parse(init.body);
      return new Response(
        JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as never,
  });
  const opts = buildGenerateOptions({ ...entry, authMode: "apiKey" } as never, sdk("claude-opus-5-5"), {
    model: "claude-opus-5-5",
    prompt: "hi",
    effort: "low",
  });
  await generateText(opts);
  assert.deepEqual(body.thinking, { type: "adaptive", display: "summarized" });
  assert.equal(body.output_config?.effort, "low");
});
