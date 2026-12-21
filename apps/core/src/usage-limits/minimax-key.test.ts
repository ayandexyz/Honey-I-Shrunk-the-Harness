import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

// config.ts resolves its file from os.homedir() at module load, so HOME points
// at a scratch dir before it is imported (as api-key-precedence.test.ts does).
const home = fs.mkdtempSync(path.join(os.tmpdir(), "usage-minimax-key-"));
process.env.HOME = home;
for (const k of ["MINIMAX_API_KEY", "MINIMAX_CODING_PLAN_API_KEY", "MINIMAX_BASE_URL", "MINIMAX_REGION", "MMX_CONFIG_DIR"]) delete process.env[k];
process.env.XDG_DATA_HOME = path.join(home, "data");
const { CN_BASE, findMiniMaxKey, GLOBAL_BASE } = await import("./minimax.js");

const write = (file: string, v: unknown) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, JSON.stringify(v)));
const config = path.join(home, ".freecode", "config.json");
const mmx = path.join(home, ".mmx", "config.json");
const opencode = path.join(home, "data", "opencode", "auth.json");
const reset = () => [config, mmx, opencode].forEach((f) => fs.rmSync(f, { force: true }));

test("nothing saved anywhere: no key", () => {
  reset();
  assert.equal(findMiniMaxKey(home), undefined);
});

test("a key saved under another provider id is never sent to MiniMax", () => {
  reset();
  write(opencode, { gateway: { key: "never" }, minimax: { key: "$MINIMAX_KEY" } });
  assert.equal(findMiniMaxKey(home), undefined, "a pi/opencode `$VAR` is theirs to resolve");
});

test("opencode's China provider key goes to the China host", () => {
  reset();
  write(opencode, { "minimax-cn": { key: "oc-key" } });
  assert.deepEqual(findMiniMaxKey(home), { key: "oc-key", base: CN_BASE });
});

test("mmx outranks opencode, and its region decides its host", () => {
  reset();
  write(opencode, { minimax: { key: "oc-key" } });
  write(mmx, { api_key: "mmx-key", region: "cn" });
  assert.deepEqual(findMiniMaxKey(home), { key: "mmx-key", base: CN_BASE });
});

test("FreeCode's own config outranks mmx; the env key outranks the config; MINIMAX_BASE_URL moves the host", () => {
  reset();
  write(mmx, { api_key: "mmx-key" });
  write(config, { providers: { minimax: { apiKey: "fc-key" } } });
  assert.deepEqual(findMiniMaxKey(home), { key: "fc-key", base: GLOBAL_BASE });
  process.env.MINIMAX_API_KEY = "env-key";
  process.env.MINIMAX_BASE_URL = "https://proxy.example";
  try {
    assert.deepEqual(findMiniMaxKey(home), { key: "env-key", base: "https://proxy.example" });
  } finally {
    delete process.env.MINIMAX_API_KEY;
    delete process.env.MINIMAX_BASE_URL;
  }
});
