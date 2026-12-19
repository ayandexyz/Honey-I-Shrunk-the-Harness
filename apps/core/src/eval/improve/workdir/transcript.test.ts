import test from "node:test";
import assert from "node:assert/strict";
import type { SerializedMessage } from "../../../session/store.js";
import { cutMiddle, renderTranscript, TRANSCRIPT_LIMITS } from "./transcript.js";

const o = { homeDir: "/home/u", sandboxPrefix: "/tmp/freecode-eval-" };
const msg = (role: "user" | "assistant", parts: SerializedMessage["parts"], synthetic?: SerializedMessage["synthetic"]): SerializedMessage =>
  ({ id: "m", role, parts, timestamp: 0, ...(synthetic ? { synthetic } : {}) }) as SerializedMessage;

test("renders what the agent said, called and got back", () => {
  const md = renderTranscript(
    [
      msg("user", [{ type: "text", content: "rename foo" }]),
      msg("assistant", [
        { type: "text", content: "Reading it first." },
        { type: "tool", tool: { name: "read", args: { filePath: "/tmp/freecode-eval-Ab12Cd/a.mjs" } }, result: "export const foo = 1;" },
      ]),
      msg("user", [{ type: "text", content: "<system-reminder>todo</system-reminder>" }], "context"),
    ],
    o,
  );
  assert.match(md, /### 1 · user\n\nrename foo/);
  assert.match(md, /Reading it first\./);
  assert.match(md, /→ read \{"filePath":"<sandbox>\/a\.mjs"\}\n← \(21 chars\)/);
  assert.match(md, /### 3 · user \(harness: context\)/);
});

test("a long tool result keeps its head and tail, and says how much was cut", () => {
  const long = `HEAD${"x".repeat(10_000)}TAIL`;
  const md = renderTranscript([msg("assistant", [{ type: "tool", tool: { name: "bash", args: {} }, result: long }])], o);
  assert.match(md, /HEAD/);
  assert.match(md, /TAIL/);
  assert.match(md, new RegExp(`\\[… ${long.length - TRANSCRIPT_LIMITS.resultChars} chars cut …\\]`));
  assert.equal(cutMiddle("short", 10), "short");
});

test("home becomes ~ and a secret-bearing line is redacted, the rest kept", () => {
  const md = renderTranscript(
    [msg("assistant", [{ type: "tool", tool: { name: "bash", args: { command: "env" } }, result: "HOME=/home/u\nKEY=sk-ant-abcdefghijklmnop\nPATH=/usr/bin" }])],
    o,
  );
  assert.match(md, /HOME=~/);
  assert.match(md, /\[redacted line\]/);
  assert.doesNotMatch(md, /sk-ant-/);
  assert.match(md, /PATH=\/usr\/bin/);
});
