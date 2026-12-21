// =============================================================================
// The proposer call: evidence in, candidate prompt changes out.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.2
//
// One non-streaming call per round. Parsing is lenient about wrapping (models
// add a code fence or a sentence however firmly you ask) and strict about
// shape: a candidate missing a field is dropped with a reason, never repaired,
// because a repaired guess is not what the proposer meant.
// =============================================================================

import { getProvider, type ProviderId } from "../../providers/index.js";
import type { ExecuteUsage } from "../../providers/types.js";
import type { ExperimentRecord } from "../experiments.js";
import type { Candidate } from "./candidate.js";
import type { PlaybookDelta } from "./delta.js";
import { parseManifest } from "./manifest.js";
import { buildProposerPrompt, PROPOSER_SYSTEM } from "./propose-prompt.js";

/** Thinking counts against the cap; a cut-off JSON array parses to nothing. */
export const PROPOSER_MAX_TOKENS = 16_000;

export type Complete = (
  system: string,
  prompt: string,
) => Promise<{ content: string; usage?: ExecuteUsage; model?: string }>;

export interface ProposeInput {
  systemMd: string;
  playbookMd: string;
  evidenceMd: string;
  ledger: readonly ExperimentRecord[];
  maxCandidates: number;
  complete: Complete;
}

export interface ProposeResult {
  candidates: Candidate[];
  /** One line per dropped candidate, or one for an unparseable reply. */
  errors: string[];
  raw: string;
  usage?: ExecuteUsage;
  model?: string;
  /** Workdir paths the agentic proposer's `read` calls opened. */
  read?: string[];
}

export function providerComplete(provider: string, model: string): Complete {
  return async (system, prompt) => {
    const p = getProvider(provider as ProviderId);
    if (!p) throw new Error(`no provider ${provider}`);
    const r = await p.execute({ system, prompt, model, maxTokens: PROPOSER_MAX_TOKENS });
    return { content: r.content ?? "", usage: r.usage, model: r.model };
  };
}

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** `{"op":"add","text"}` / `{"op":"edit","id","text"}` / `{"op":"remove","id"}`; whether the id exists is `checkDelta`'s call. */
export function toDelta(v: unknown): PlaybookDelta | string {
  if (!v || typeof v !== "object") return "missing delta";
  const d = v as Record<string, unknown>;
  const id = typeof d.id === "string" ? d.id.trim() : "";
  if (d.op === "add") return str(d.text) ? { op: "add", text: d.text.trim() } : "add without text";
  if (d.op === "edit") return !id ? "edit without id" : str(d.text) ? { op: "edit", id, text: d.text.trim() } : "edit without text";
  if (d.op === "remove") return id ? { op: "remove", id } : "remove without id";
  return `unknown delta op ${String(d.op)}`;
}

function toCandidate(v: unknown): Candidate | string {
  if (!v || typeof v !== "object") return "not an object";
  const o = v as Record<string, unknown>;
  for (const k of ["hypothesis", "pattern"] as const) if (!str(o[k])) return `missing ${k}`;
  const delta = toDelta(o.delta);
  if (typeof delta === "string") return delta;
  if (!Array.isArray(o.evidence) || !o.evidence.every(str)) return "evidence is not a list of labels";
  return {
    hypothesis: (o.hypothesis as string).trim(),
    pattern: (o.pattern as string).trim(),
    evidence: (o.evidence as string[]).map((e) => e.trim()),
    delta,
  };
}

export function parseCandidates(raw: string, max: number): { candidates: Candidate[]; errors: string[] } {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  let parsed: unknown;
  try {
    parsed = start >= 0 && end > start ? JSON.parse(raw.slice(start, end + 1)) : undefined;
  } catch {
    parsed = undefined;
  }
  const list = (parsed as { candidates?: unknown } | undefined)?.candidates;
  if (!Array.isArray(list)) return { candidates: [], errors: ["reply is not {\"candidates\": [...]}"] };
  const candidates: Candidate[] = [];
  const errors: string[] = [];
  list.forEach((v, i) => {
    const c = toCandidate(v);
    if (typeof c === "string") errors.push(`candidate ${i + 1}: ${c}`);
    else if (candidates.length < max) {
      const m = (v as { manifest?: unknown }).manifest;
      const manifest = m === undefined ? undefined : parseManifest(m);
      if (typeof manifest === "string") errors.push(`candidate ${i + 1}: ${manifest}, kept without it`);
      candidates.push(manifest && typeof manifest !== "string" ? { ...c, manifest } : c);
    }
    else errors.push(`candidate ${i + 1}: over the limit of ${max}`);
  });
  return { candidates, errors };
}

export async function propose(input: ProposeInput): Promise<ProposeResult> {
  const prompt = buildProposerPrompt(input);
  const reply = await input.complete(PROPOSER_SYSTEM, prompt);
  return { ...parseCandidates(reply.content, input.maxCandidates), raw: reply.content, usage: reply.usage, model: reply.model };
}
