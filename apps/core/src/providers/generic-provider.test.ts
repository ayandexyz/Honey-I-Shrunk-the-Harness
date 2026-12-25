import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildGenerateOptions } from "./generic-provider.js";

// These assertions describe the API-key request shape; pin the auth mode so
// they don't flip on a machine whose config resolves anthropic to OAuth.
// The OAuth shape has its own tests in anthropic-oauth.test.ts.
process.env.FREECODE_ANTHROPIC_AUTH = "api-key";

// applyEffort() now consults models.dev's cached per-model reasoning_options
// (effort.ts's modelsDevEffortValues) before falling back to a catalogue
// entry's static effortValues — and buildGenerateOptions always resolves
// *some* model id (opts.model or entry.defaultModel) to look that up with.
// Without this redirect, every effort assertion below would silently read
// whatever happens to be in the developer's real ~/.freecode/cache —
// exactly the non-hermetic failure mode models-dev-vision.test.ts's own
// comment describes. An empty fixture means "models.dev has no opinion",
// so these tests exercise only the catalogue-level fallback, as written.
const modelsDevCacheDir = fs.mkdtempSync(
  path.join(os.tmpdir(), "freecode-generic-provider-"),
);
process.env.FREECODE_MODELS_CACHE_FILE = path.join(
  modelsDevCacheDir,
  "models-dev.json",
);
fs.writeFileSync(
  process.env.FREECODE_MODELS_CACHE_FILE,
  JSON.stringify({ timestamp: Date.now(), data: [] }),
);

import { resolveCatalogue } from "./catalogue.js";
import type { ProviderCatalogueEntry } from "./catalogue.js";

const modelHandle = { __model: true };

// Entries come from the catalogue rather than being re-declared here. Local
// literals cannot catch drift: if resolution stopped setting `effortFamily` on
// gemini, or moved zai off @ai-sdk/anthropic, every assertion below would go
// on passing against a fixture that no longer describes anything real.
function entry(id: string): ProviderCatalogueEntry {
  const found = resolveCatalogue().find((e) => e.id === id);
  assert.ok(found, `${id} is not in the resolved catalogue`);
  return found;
}

const anthropicEntry = entry("anthropic");
const openaiEntry = entry("openai");
const geminiEntry = entry("gemini");
const minimaxEntry = entry("minimax");
// groq now carries an effortFamily (see below) — mistral stays genuinely
// unconfigured, so it's the right fixture for "no effortFamily" assertions.
const openaiCompatibleEntry = entry("groq");
const noEffortEntry = entry("mistral");
const zaiEntry = entry("zai");
const deepseekEntry = entry("deepseek");
const groqEntry = entry("groq");
const xaiEntry = entry("xai");
const moonshotEntry = entry("moonshotai");

test("anthropic-family: system goes through buildAnthropicSystemParam, messages get cache breakpoints", () => {
  const opts = buildGenerateOptions(anthropicEntry, modelHandle, {
    system: "be helpful",
    messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }] as any,
  });
  assert.equal(opts.model, modelHandle);
  assert.equal(opts.system, "be helpful");
  assert.ok(Array.isArray(opts.messages));
});

test("minimax (effortFamily verified): an explicit effort is routed under providerOptions.anthropic", () => {
  const opts = buildGenerateOptions(minimaxEntry, modelHandle, {
    prompt: "hi",
    effort: "high",
  });
  assert.deepEqual((opts.providerOptions as any).anthropic, { effort: "high" });
});

test("minimax: an unset effort falls back to the catalogue's defaultEffort, not the provider's own (max) default", () => {
  const opts = buildGenerateOptions(minimaxEntry, modelHandle, {
    prompt: "hi",
  });
  assert.deepEqual((opts.providerOptions as any).anthropic, { effort: "medium" });
});

test("minimax: FREECODE_MINIMAX_THINKING=1 asks for thinking alongside the effort, and only for minimax", () => {
  process.env.FREECODE_MINIMAX_THINKING = "1";
  try {
    const opts = buildGenerateOptions(minimaxEntry, modelHandle, { prompt: "hi" });
    assert.deepEqual((opts.providerOptions as any).anthropic, {
      thinking: { type: "adaptive" },
      effort: "medium",
    });
    // The flag leaves other providers' requests as they are without it (a
    // Claude 5 default model carries its own `thinking.display`).
    const other = buildGenerateOptions(anthropicEntry, modelHandle, { prompt: "hi" });
    delete process.env.FREECODE_MINIMAX_THINKING;
    const without = buildGenerateOptions(anthropicEntry, modelHandle, { prompt: "hi" });
    assert.deepEqual(other.providerOptions, without.providerOptions);
  } finally {
    delete process.env.FREECODE_MINIMAX_THINKING;
  }
});

test("anthropic: an unset effort stays unset — only minimax carries a defaultEffort fallback", () => {
  const opts = buildGenerateOptions(anthropicEntry, modelHandle, {
    prompt: "hi",
  });
  // The default model (Claude 5) carries `thinking.display` — see
  // thinking-display.test.ts; effort is what this test is about.
  assert.equal((opts.providerOptions as any)?.anthropic?.effort, undefined);
});

test("anthropic: Claude Opus 5.x gets low effort by default; an explicit effort wins", () => {
  const unset = buildGenerateOptions(anthropicEntry, modelHandle, { prompt: "hi", model: "claude-opus-5-5" });
  assert.equal((unset.providerOptions as any).anthropic.effort, "low");
  const chosen = buildGenerateOptions(anthropicEntry, modelHandle, {
    prompt: "hi",
    model: "claude-opus-5-5",
    effort: "high",
  });
  assert.equal((chosen.providerOptions as any).anthropic.effort, "high");
});

test("anthropic (effortFamily set): effort is routed under providerOptions.anthropic", () => {
  const opts = buildGenerateOptions(anthropicEntry, modelHandle, {
    prompt: "hi",
    effort: "high",
  });
  assert.equal((opts.providerOptions as any).anthropic.effort, "high");
});

test("openai: sessionId sets providerOptions.openai.promptCacheKey", () => {
  const opts = buildGenerateOptions(openaiEntry, modelHandle, {
    prompt: "hi",
    sessionId: "sess-123",
  });
  assert.equal((opts.providerOptions as any).openai.promptCacheKey, "sess-123");
});

test("openai: system is flattened to a plain string, not the anthropic block form", () => {
  const opts = buildGenerateOptions(openaiEntry, modelHandle, {
    system: [{ text: "one" }, { text: "two" }],
  } as any);
  assert.equal(opts.system, "one\n\ntwo");
});

test("gemini: xhigh effort clamps to high thinkingLevel", () => {
  const opts = buildGenerateOptions(geminiEntry, modelHandle, {
    prompt: "hi",
    effort: "xhigh",
  });
  assert.deepEqual((opts.providerOptions as any).google, {
    thinkingConfig: { thinkingLevel: "high" },
  });
});

test("maxOutputTokens: caller override wins over catalogue default", () => {
  const opts = buildGenerateOptions(minimaxEntry, modelHandle, {
    prompt: "hi",
    maxTokens: 9000,
  });
  assert.equal(opts.maxOutputTokens, 9000);
});

test("maxOutputTokens: falls back to the catalogue entry's own value", () => {
  const opts = buildGenerateOptions(minimaxEntry, modelHandle, { prompt: "hi" });
  // Read off the entry, not a copy of its number — minimax's reservation is
  // OUTPUT_TOKEN_CAP, and hardcoding 32_000 here would keep passing after the
  // cap moved.
  assert.equal(opts.maxOutputTokens, minimaxEntry.maxOutputTokens);
  assert.ok(minimaxEntry.maxOutputTokens > 4096, "expected minimax's override");
});


test("openai-compatible: openai-shaped system, but no promptCacheKey", () => {
  // promptCacheKey is OpenAI's own parameter. openai-compatible endpoints are
  // a different 172 vendors, and passing an unknown field risks a 400 — so the
  // cache key stays keyed to @ai-sdk/openai exactly, not to the request shape.
  const opts = buildGenerateOptions(openaiCompatibleEntry, modelHandle, {
    system: [{ text: "one" }, { text: "two" }],
    sessionId: "sess-123",
  } as any);
  assert.equal(opts.system, "one\n\ntwo");
  assert.equal(opts.providerOptions, undefined);
});

test("openai-compatible: no effortFamily means effort is never routed", () => {
  const opts = buildGenerateOptions(noEffortEntry, modelHandle, {
    prompt: "hi",
    effort: "high",
  });
  assert.equal(opts.providerOptions, undefined);
});

// =============================================================================
// New effortFamily branches (deepseek, groq, xai, openai-compatible) — each
// verified against the named AI SDK package's own source or the vendor's
// docs; see catalogue.ts's OVERRIDES comments for the citation per entry.
// =============================================================================

test("deepseek: effort is routed under providerOptions.deepseek.reasoningEffort, unclamped", () => {
  const opts = buildGenerateOptions(deepseekEntry, modelHandle, {
    prompt: "hi",
    effort: "xhigh",
  });
  assert.deepEqual((opts.providerOptions as any).deepseek, { reasoningEffort: "xhigh" });
});

test("deepseek: no defaultEffort — an unset effort stays unset", () => {
  const opts = buildGenerateOptions(deepseekEntry, modelHandle, { prompt: "hi" });
  assert.equal(opts.providerOptions, undefined);
});

test("groq: effort is routed under providerOptions.groq.reasoningEffort, clamped to its low/medium/high range", () => {
  const opts = buildGenerateOptions(groqEntry, modelHandle, {
    prompt: "hi",
    effort: "max",
  });
  assert.deepEqual((opts.providerOptions as any).groq, { reasoningEffort: "high" });
});

test("xai: effort is routed under providerOptions.xai.reasoningEffort, clamped to its low..xhigh range", () => {
  const opts = buildGenerateOptions(xaiEntry, modelHandle, {
    prompt: "hi",
    effort: "max",
  });
  assert.deepEqual((opts.providerOptions as any).xai, { reasoningEffort: "xhigh" });
});

test("moonshotai (openai-compatible family): effort lands under providerOptions[entry.id], not a fixed key", () => {
  const opts = buildGenerateOptions(moonshotEntry, modelHandle, {
    prompt: "hi",
    effort: "high",
  });
  assert.deepEqual((opts.providerOptions as any).moonshotai, { reasoningEffort: "high" });
});

test("moonshotai: an unset effort falls back to defaultEffort, clamped — medium isn't in its low|high|max range", () => {
  const opts = buildGenerateOptions(moonshotEntry, modelHandle, { prompt: "hi" });
  // defaultEffort is "medium"; moonshotai's effortValues are ["low","high","max"],
  // and the clamp prefers the cheaper neighbor, so "medium" snaps to "low".
  assert.deepEqual((opts.providerOptions as any).moonshotai, { reasoningEffort: "low" });
});

test("anthropic-family branch is keyed on the SDK package, not the provider id", () => {
  // zai and minimax are not "anthropic", but they speak the Messages shape.
  const opts = buildGenerateOptions(zaiEntry, modelHandle, {
    system: [{ text: "sys" }],
    messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }] as any,
  } as any);
  // buildAnthropicSystemParam produces block form, not a joined string.
  assert.notEqual(opts.system, "sys");
  assert.ok(Array.isArray(opts.messages));
});

// =============================================================================
// ephemeralTail — mutable per-turn state (memory/todos/reminders) must enter
// the prompt AFTER the cache anchors, as a final user message. If it ever
// carries a breakpoint, or the anchors move onto it, every change to it
// re-writes the cached prefix — the exact D2 bust it exists to prevent.
// =============================================================================

const tailConversation = [
  { role: "user", parts: [{ type: "text", content: "question one" }] },
  { role: "assistant", parts: [{ type: "text", content: "answer one" }] },
  { role: "user", parts: [{ type: "text", content: "question two" }] },
] as any;

function cacheMarkerOf(msg: any): unknown {
  const content = msg.content;
  if (typeof content === "string") return undefined;
  const last = content[content.length - 1];
  return last?.providerOptions?.anthropic?.cacheControl;
}

test("anthropic-family: ephemeralTail is appended after the cache anchors and carries no breakpoint", () => {
  const opts = buildGenerateOptions(anthropicEntry, modelHandle, {
    system: "be helpful",
    messages: tailConversation,
    ephemeralTail: "<system-reminder>todo state</system-reminder>",
  } as any);
  const msgs = opts.messages;
  // Appended as the final user message, verbatim.
  const tail = msgs[msgs.length - 1];
  assert.equal(tail.role, "user");
  assert.equal(tail.content, "<system-reminder>todo state</system-reminder>");
  // The tail changes every request, so it must never be a cache anchor…
  assert.equal(cacheMarkerOf(tail), undefined);
  // …and the write anchor must still sit on the last REAL message, so the
  // next request's read anchor lands on a prefix an entry was written for.
  assert.ok(cacheMarkerOf(msgs[msgs.length - 2]));
});

test("anthropic-family: no ephemeralTail leaves messages untouched", () => {
  const opts = buildGenerateOptions(anthropicEntry, modelHandle, {
    system: "be helpful",
    messages: tailConversation,
  } as any);
  assert.equal(opts.messages.length, 3);
});

test("openai-shaped: ephemeralTail is appended as the final user message", () => {
  const opts = buildGenerateOptions(openaiEntry, modelHandle, {
    system: "be helpful",
    messages: tailConversation,
    ephemeralTail: "reminder text",
  } as any);
  const msgs = opts.messages;
  assert.equal(msgs.length, 4);
  assert.deepEqual(msgs[msgs.length - 1], {
    role: "user",
    content: "reminder text",
  });
});

test("toolChoice: none rides along only with tools, on every request shape", () => {
  const tools = [{ name: "read", description: "r", parameters: { type: "object", properties: {} } }] as any;
  const messages = [{ role: "user", parts: [{ type: "text", text: "hi" }] }] as any;
  for (const e of [anthropicEntry, openaiEntry, minimaxEntry]) {
    assert.equal(buildGenerateOptions(e, modelHandle, { messages, tools, toolChoice: "none" }).toolChoice, "none");
    assert.equal(buildGenerateOptions(e, modelHandle, { messages, tools }).toolChoice, undefined);
    assert.equal(buildGenerateOptions(e, modelHandle, { messages, toolChoice: "none" }).toolChoice, undefined);
  }
});
