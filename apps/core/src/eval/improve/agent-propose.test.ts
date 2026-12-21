import test from "node:test";
import assert from "node:assert/strict";
import type { SerializedMessage } from "../../session/store.js";
import { agentPrompt, finalReply, parseAgentReply } from "./agent-propose.js";

const m = (role: "user" | "assistant", ...texts: string[]): SerializedMessage =>
  ({ id: "m", role, timestamp: 0, parts: texts.map((content) => ({ type: "text", content })) }) as SerializedMessage;

test("the reply is the last assistant message with text, not the narration before it", () => {
  const tool = { id: "t", role: "assistant", timestamp: 0, parts: [{ type: "tool", tool: { name: "read", args: {} }, result: "x" }] } as SerializedMessage;
  const messages = [m("user", "go"), m("assistant", "Reading README first."), tool, m("assistant", '{"candidates":[]}'), tool];
  assert.equal(finalReply(messages), '{"candidates":[]}');
  assert.equal(finalReply([m("user", "go")]), "");
});

test("the prompt points at README and caps the candidates", () => {
  const p = agentPrompt(3);
  assert.match(p, /README\.md/);
  assert.match(p, /at most 3 changes/);
});

test("suite-qualified labels, as the workdir's folders invite, are cited as case:<id>", () => {
  const raw = JSON.stringify({
    candidates: [
      {
        hypothesis: "h", pattern: "p", delta: { op: "add", text: "t" },
        evidence: ["case:trajectory/a", "case:b", "signal:warn:x"],
        manifest: { rootCause: "r", targets: ["case:coding/c"], atRisk: ["case:d"] },
      },
    ],
  });
  const [c] = parseAgentReply(raw, 3).candidates;
  assert.deepEqual(c.evidence, ["case:a", "case:b", "signal:warn:x"]);
  assert.deepEqual([c.manifest?.targets, c.manifest?.atRisk], [["c"], ["d"]]);
});
