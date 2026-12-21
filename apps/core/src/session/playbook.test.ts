import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePlaybook, renderPlaybook } from "./playbook.js";
import { loadSystemPrompt, loadSystemPromptFor } from "./prompt.js";

const here = dirname(fileURLToPath(import.meta.url));

test("a playbook parses to id + text; comments and blank lines are not rules", () => {
  const { rules, errors } = parsePlaybook(
    "<!--\n- not a rule inside a comment? it is a bullet line, so it must have an id\n-->\n\n- [pb-0001] Read a named file first.\n- [pb-0003]   Stop once it is answered.  \n",
  );
  assert.deepEqual(rules, [
    { id: "pb-0001", text: "Read a named file first." },
    { id: "pb-0003", text: "Stop once it is answered." },
  ]);
  assert.deepEqual(errors, ['line 2: a rule needs an id, as "- [pb-0001] text"'], "a bullet without an id is reported, never kept");
});

test("a repeated id is an error and the second copy is dropped", () => {
  const { rules, errors } = parsePlaybook("- [pb-0001] a\n- [pb-0001] b\n- [pb-12] c\n");
  assert.deepEqual(rules, [{ id: "pb-0001", text: "a" }]);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /pb-0001 appears twice/);
});

test("the model sees plain bullets under one heading, ids stripped; nothing at all when empty", () => {
  assert.equal(renderPlaybook([]), "");
  assert.equal(
    renderPlaybook([{ id: "pb-0001", text: "Read first." }, { id: "pb-0002", text: "Stop early." }]),
    "## Learned rules\n\n- Read first.\n- Stop early.",
  );
});

test("the shipped playbook parses cleanly and is empty (seed decision, spec §8 Q1)", () => {
  const { rules, errors } = parsePlaybook(readFileSync(join(here, "prompt", "playbook.md"), "utf-8"));
  assert.deepEqual(errors, []);
  assert.deepEqual(rules, []);
});

test("rules land after system.md and before APPEND_SYSTEM.md; a user's SYSTEM.md drops them; FREECODE_SYSTEM_FILE keeps them", async () => {
  const global = mkdtempSync(join(tmpdir(), "freecode-playbook-"));
  const project = mkdtempSync(join(tmpdir(), "freecode-playbook-project-"));
  mkdirSync(join(project, ".freecode"));
  try {
    const shipped = (await loadSystemPrompt()).trim();
    const file = join(global, "playbook-variant.md");
    writeFileSync(file, "- [pb-0001] Read first.\n");
    const env = { FREECODE_PLAYBOOK_FILE: file };

    assert.equal(await loadSystemPromptFor(project, global), shipped, "empty shipped playbook: byte-identical prompt");
    assert.equal(await loadSystemPromptFor(project, global, env), `${shipped}\n\n## Learned rules\n\n- Read first.`);
    assert.equal(await loadSystemPromptFor(project, global, { ...env, FREECODE_PLAYBOOK: "0" }), shipped);

    writeFileSync(join(global, "APPEND_SYSTEM.md"), "User rule.\n");
    assert.match(await loadSystemPromptFor(project, global, env), /## Learned rules\n\n- Read first\.\n\nUser rule\.$/);

    const system = join(global, "system-variant.md");
    writeFileSync(system, "You are VARIANT.\n");
    assert.equal(
      await loadSystemPromptFor(project, global, { ...env, FREECODE_SYSTEM_FILE: system }),
      "You are VARIANT.\n\n## Learned rules\n\n- Read first.\n\nUser rule.",
    );

    writeFileSync(join(global, "SYSTEM.md"), "You are GLOBAL.");
    assert.equal(await loadSystemPromptFor(project, global, env), "You are GLOBAL.\n\nUser rule.", "a user's SYSTEM.md replaces the playbook too");
  } finally {
    rmSync(global, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
});
