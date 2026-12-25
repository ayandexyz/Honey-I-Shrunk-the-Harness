// A steer is a second `session.send` while a turn streams; core answers it at
// once with `{ queued }`. Until 2026-12-25 that answer cleared the client's one
// stream slot, nothing reset the running turn's idle deadline any more, and the
// turn failed "timed out after 660000ms" while core was still working on it.
// A fake core and a 200ms deadline make that eleven minutes fit in a test.

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "freecode-ipc-"));
writeFileSync(join(root, "pnpm-workspace.yaml"), "packages: []\n");
mkdirSync(join(root, "apps/core/dist"), { recursive: true });
mkdirSync(join(root, "apps/core/src"), { recursive: true });
// A turn streams one event every 50ms for 600ms; a steer that lands while it
// runs is answered at once, as server.ts does.
writeFileSync(
  join(root, "apps/core/dist/server.js"),
  `
const rl = require("readline").createInterface({ input: process.stdin });
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
let busy = false;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method !== "session.send") return reply(msg.id, null);
  if (busy) return reply(msg.id, { queued: true, id: "q1" });
  busy = true;
  let n = 0;
  const t = setInterval(() => {
    process.stdout.write(JSON.stringify({ type: "text_delta", delta: "x" }) + "\\n");
    if (++n === 12) { clearInterval(t); busy = false; reply(msg.id, { content: "done" }); }
  }, 50);
});
`,
);
process.env.FREECODE_ROOT = root;
delete process.env.FREECODE_BUNDLED;

const client = await import("./client.js");

after(() => {
  client.stopCli();
  client.setStreamIdleTimeoutForTests();
  rmSync(root, { recursive: true, force: true });
});

test("a steer mid-turn does not orphan the turn's idle deadline", async () => {
  client.setStreamIdleTimeoutForTests(200);
  client.startCli(() => {});
  const events: string[] = [];
  const onEvent = (e: { type: string }) => events.push(e.type);

  const turn = client.sessionSendStreaming("s", "go", undefined, undefined, undefined, onEvent as never);
  await new Promise((r) => setTimeout(r, 120));
  const steer = await client.sessionSendStreaming(
    "s", "write it now", undefined, undefined, undefined, onEvent as never, undefined, "steer",
  );
  assert.deepEqual(steer, { queued: true, id: "q1" });

  // Before the fix this rejected ~200ms after the steer settled.
  assert.deepEqual(await turn, { content: "done" });
  assert.equal(events.length, 12);
});
