import test from "node:test";
import assert from "node:assert/strict";
import { THINKING_BINDING_BETA, withThinkingBinding } from "./thinking-binding.js";

const replaying = {
  model: "claude-opus-5-5",
  messages: [
    { role: "user", content: "x" },
    { role: "assistant", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: "y" }] },
  ],
};

test("a request that replays a thinking block opts into drop_block", () => {
  const out = withThinkingBinding(JSON.stringify(replaying), new Headers({ "anthropic-beta": "oauth-2025-04-20" }));
  assert.ok(out);
  assert.deepEqual(JSON.parse(out.body).thinking, {
    type: "adaptive",
    block_binding: { prefix_mismatch_behavior: "drop_block" },
  });
  assert.equal(out.headers.get("anthropic-beta"), `oauth-2025-04-20,${THINKING_BINDING_BETA}`);
});

test("an explicit thinking config keeps its own fields", () => {
  const body = { ...replaying, thinking: { type: "adaptive", display: "summarized" } };
  const out = withThinkingBinding(JSON.stringify(body), new Headers());
  assert.deepEqual(JSON.parse(out!.body).thinking, {
    type: "adaptive",
    display: "summarized",
    block_binding: { prefix_mismatch_behavior: "drop_block" },
  });
  assert.equal(out!.headers.get("anthropic-beta"), THINKING_BINDING_BETA);
});

test("a request that replays no thinking is sent untouched", () => {
  const body = { model: "m", messages: [{ role: "user", content: [{ type: "text", text: "x" }] }] };
  assert.equal(withThinkingBinding(JSON.stringify(body), new Headers()), undefined);
  assert.equal(withThinkingBinding("not json", new Headers()), undefined);
});
