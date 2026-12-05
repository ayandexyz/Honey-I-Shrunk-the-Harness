// =============================================================================
// A candidate → the file a side of `eval ab` loads.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.2
//
//   append           the text itself, for FREECODE_APPEND_SYSTEM_FILE
//   replace-section  a full system.md with one `## ` section's body swapped,
//                    for FREECODE_SYSTEM_FILE — the only way to retract a rule
// =============================================================================

import type { Candidate } from "./candidate.js";

export function variantEnv(c: Candidate): "FREECODE_APPEND_SYSTEM_FILE" | "FREECODE_SYSTEM_FILE" {
  return c.kind === "append" ? "FREECODE_APPEND_SYSTEM_FILE" : "FREECODE_SYSTEM_FILE";
}

/** `## ` heading line (trimmed) → the body under it, up to the next one. */
export function sectionBodies(md: string): Map<string, string> {
  const out = new Map<string, string>();
  let heading: string | undefined;
  let body: string[] = [];
  for (const line of md.split("\n")) {
    if (line.startsWith("## ")) {
      if (heading !== undefined) out.set(heading, body.join("\n"));
      heading = line.trim();
      body = [];
    } else if (heading !== undefined) {
      body.push(line);
    }
  }
  if (heading !== undefined) out.set(heading, body.join("\n"));
  return out;
}

export function buildVariant(c: Candidate, systemMd: string): string {
  if (c.kind === "append") return `${c.text.trim()}\n`;
  const lines = systemMd.split("\n");
  const start = lines.findIndex((l) => l.trim() === c.section);
  if (start < 0) throw new Error(`no section "${c.section}" in system.md`);
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  const body = c.text.trim() ? ["", c.text.trim(), ""] : [""];
  return [...lines.slice(0, start + 1), ...body, ...lines.slice(end)].join("\n");
}
