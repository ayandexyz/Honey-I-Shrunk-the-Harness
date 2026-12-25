import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEffort, catalogueDefaultEffort, clampToSupported } from "./effort.js";

test("clampToSupported: a supported value passes through unchanged", () => {
  assert.equal(clampToSupported("high", ["low", "high"]), "high");
});

test("clampToSupported: undefined values means the full five-tier scale is accepted", () => {
  assert.equal(clampToSupported("xhigh", undefined), "xhigh");
});

test("clampToSupported: an unsupported top-tier value snaps down to the highest one available", () => {
  assert.equal(clampToSupported("max", ["low", "medium", "high"]), "high");
  assert.equal(clampToSupported("xhigh", ["low", "medium", "high"]), "high");
});

test("clampToSupported: a value with no higher option snaps to the nearest lower one", () => {
  assert.equal(clampToSupported("max", ["low", "high", "xhigh"]), "xhigh");
});

test("clampToSupported: equidistant between two supported values prefers the cheaper (lower) one", () => {
  // "medium" sits exactly between "low" and "high" in EFFORT_ORDER.
  assert.equal(clampToSupported("medium", ["low", "high", "max"]), "low");
});

test("applyEffort: no effort and no effortFamily are both no-ops", () => {
  const opts: { providerOptions?: Record<string, unknown> } = {};
  applyEffort(opts, { id: "x" }, undefined);
  assert.equal(opts.providerOptions, undefined);
  applyEffort(opts, { id: "x", effortFamily: "anthropic" }, undefined);
  assert.equal(opts.providerOptions, undefined);
  applyEffort(opts, { id: "x" }, "high");
  assert.equal(opts.providerOptions, undefined);
});

test("applyEffort: openai-compatible family keys providerOptions by the entry id, not a fixed string", () => {
  const opts: { providerOptions?: Record<string, unknown> } = {};
  applyEffort(opts, { id: "some-vendor", effortFamily: "openai-compatible" }, "low");
  assert.deepEqual(opts.providerOptions, { "some-vendor": { reasoningEffort: "low" } });
});

test("applyEffort: clamps before writing the provider options, not after", () => {
  const opts: { providerOptions?: Record<string, unknown> } = {};
  applyEffort(
    opts,
    { id: "groq", effortFamily: "groq", effortValues: ["low", "medium", "high"] },
    "max",
  );
  assert.deepEqual(opts.providerOptions, { groq: { reasoningEffort: "high" } });
});

test("applyEffort: merges into providerOptions rather than clobbering an existing key", () => {
  const opts: { providerOptions?: Record<string, unknown> } = {
    providerOptions: { anthropic: { somethingElse: true } },
  };
  applyEffort(opts, { id: "anthropic", effortFamily: "anthropic" }, "high");
  assert.deepEqual(opts.providerOptions, {
    anthropic: { somethingElse: true, effort: "high" },
  });
});

test("catalogueDefaultEffort: FREECODE_DEFAULT_EFFORT=0 turns the catalogue default off", (t) => {
  t.after(() => delete process.env.FREECODE_DEFAULT_EFFORT);
  assert.equal(catalogueDefaultEffort({ id: "minimax", defaultEffort: "medium" }), "medium");
  process.env.FREECODE_DEFAULT_EFFORT = "0";
  assert.equal(catalogueDefaultEffort({ id: "minimax", defaultEffort: "medium" }), undefined);
});

test("Claude Opus 5.x defaults to low effort; other Claude models keep the API's", () => {
  const anthropic = { id: "anthropic", defaultEffort: undefined };
  for (const m of ["claude-opus-5-5", "claude-opus-5"]) {
    assert.equal(catalogueDefaultEffort(anthropic, m), "low", m);
  }
  for (const m of ["claude-sonnet-5-5", "claude-opus-4-8", "claude-fable-5-1", "claude-opus-50", undefined]) {
    assert.equal(catalogueDefaultEffort(anthropic, m), undefined, String(m));
  }
  // A per-model default is per provider: another endpoint serving the id keeps its own.
  assert.equal(catalogueDefaultEffort({ id: "minimax", defaultEffort: "medium" }, "claude-opus-5-5"), "medium");
});

test("FREECODE_DEFAULT_EFFORT=0 turns the per-model default off too", () => {
  process.env.FREECODE_DEFAULT_EFFORT = "0";
  try {
    assert.equal(catalogueDefaultEffort({ id: "anthropic", defaultEffort: undefined }, "claude-opus-5-5"), undefined);
  } finally {
    delete process.env.FREECODE_DEFAULT_EFFORT;
  }
});
