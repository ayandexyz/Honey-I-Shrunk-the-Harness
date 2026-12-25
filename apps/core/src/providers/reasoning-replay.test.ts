// Signed thinking blocks must go back to the provider that wrote them, in
// front of the tool calls they led to. Before this, the stream normalizer
// dropped them and `convertToCoreMessages` rebuilt each assistant turn from
// text and tool calls alone, so Opus 5.5 and MiniMax-M3 re-derived their plan
// from the bare call log on every step of a tool loop (session 9895811a:
// 7–10K thinking tokens for one-line bash calls).

import test from "node:test";
import assert from "node:assert/strict";
import { generateText, streamText } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { normalizeAiSdkStream } from "./streaming.js";
import { convertToCoreMessages } from "./utils.js";

async function* fakeStream(chunks: Array<{ type: string } & Record<string, unknown>>) {
  for (const c of chunks) yield c;
}

async function collect(gen: AsyncGenerator<unknown>) {
  const out: any[] = [];
  for await (const c of gen) out.push(c);
  return out;
}

const signed = (signature: string) => ({ providerMetadata: { anthropic: { signature } } });

test("the stream yields a thinking block once its signature has arrived", async () => {
  const out = await collect(
    normalizeAiSdkStream(
      fakeStream([
        { type: "reasoning-start", id: "0" },
        { type: "reasoning-delta", id: "0", text: "plan: " },
        { type: "reasoning-delta", id: "0", text: "read it" },
        { type: "reasoning-delta", id: "0", text: "", ...signed("sig-1") },
        { type: "reasoning-end", id: "0" },
        { type: "reasoning-start", id: "1", providerMetadata: { anthropic: { redactedData: "opaque" } } },
        { type: "reasoning-end", id: "1" },
        { type: "finish", finishReason: "tool-calls" },
      ]),
    ),
  );
  const blocks = out.filter((c) => c.type === "reasoning_block").map((c) => c.block);
  assert.deepEqual(blocks, [
    { text: "plan: read it", signature: "sig-1" },
    { text: "", redactedData: "opaque" },
  ]);
  // The live reasoning display is unchanged.
  assert.deepEqual(
    out.filter((c) => c.type === "thinking_delta").map((c) => c.delta),
    ["plan: ", "read it"],
  );
});

test("an unsigned thinking block is not kept: the provider could not accept it back", async () => {
  const out = await collect(
    normalizeAiSdkStream(
      fakeStream([
        { type: "reasoning-start", id: "0" },
        { type: "reasoning-delta", id: "0", text: "thinking" },
        { type: "reasoning-end", id: "0" },
        { type: "finish", finishReason: "stop" },
      ]),
    ),
  );
  assert.equal(out.filter((c) => c.type === "reasoning_block").length, 0);
});

const history = (provider: string) =>
  [
    { id: "u", role: "user", timestamp: 0, parts: [{ type: "text", content: "fix it" }] },
    {
      id: "a",
      role: "assistant",
      timestamp: 0,
      parts: [
        { type: "reasoning", provider, block: { text: "", signature: "sig-1" } },
        { type: "text", content: "Reading." },
        {
          type: "tool",
          tool: { id: "t1", tool: "read", args: { filePath: "a.ts" }, execution: "sequential" },
          result: "contents",
        },
      ],
    },
  ] as never;

test("thinking leads the assistant message, and only for the provider that wrote it", () => {
  const [, assistant] = convertToCoreMessages(history("anthropic"), "anthropic") as any[];
  assert.deepEqual(
    assistant.content.map((p: any) => p.type),
    ["reasoning", "text", "tool-call"],
  );
  assert.deepEqual(assistant.content[0].providerOptions, { anthropic: { signature: "sig-1" } });

  for (const target of ["minimax", undefined]) {
    const [, other] = convertToCoreMessages(history("anthropic"), target) as any[];
    assert.deepEqual(other.content.map((p: any) => p.type), ["text", "tool-call"], `target ${target}`);
  }
});

test("a text-only reply keeps its thinking too", () => {
  const msgs = [
    { id: "a", role: "assistant", timestamp: 0, parts: [
      { type: "reasoning", provider: "minimax", block: { text: "t", signature: "s" } },
      { type: "text", content: "Done." },
    ] },
  ] as never;
  const [wire] = convertToCoreMessages(msgs, "minimax") as any[];
  assert.deepEqual(wire.content.map((p: any) => p.type), ["reasoning", "text"]);
  assert.equal((convertToCoreMessages(msgs) as any[])[0].content, "Done.");
});

test("on the wire it is a signed thinking block before the tool_use (real @ai-sdk/anthropic)", async () => {
  let body: any;
  const anthropic = createAnthropic({
    apiKey: "test",
    fetch: (async (_url: unknown, init: { body: string }) => {
      body = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as never,
  });
  await generateText({
    model: anthropic("claude-opus-5-5"),
    messages: convertToCoreMessages(history("anthropic"), "anthropic"),
  });
  const assistant = body.messages.find((m: any) => m.role === "assistant");
  assert.deepEqual(assistant.content[0], { type: "thinking", thinking: "", signature: "sig-1" });
  assert.deepEqual(
    assistant.content.map((b: any) => b.type),
    ["thinking", "text", "tool_use"],
  );
});

test("a real Anthropic SSE stream through streamText yields the signed block", async () => {
  const sse = (events: object[]) =>
    events.map((e: any) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const anthropic = createAnthropic({
    apiKey: "test",
    fetch: (async () =>
      new Response(
        sse([
          { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } },
          { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-live" } },
          { type: "content_block_stop", index: 0 },
          { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "hi" } },
          { type: "content_block_stop", index: 1 },
          { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
          { type: "message_stop" },
        ]),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      )) as never,
  });
  const result = streamText({ model: anthropic("claude-opus-5-5"), prompt: "x" });
  const out = await collect(normalizeAiSdkStream(result.fullStream as never));
  assert.deepEqual(
    out.filter((c) => c.type === "reasoning_block").map((c) => c.block),
    [{ text: "", signature: "sig-live" }],
  );
});
