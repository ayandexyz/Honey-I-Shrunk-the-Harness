// =============================================================================
// Which recorded sessions are the user's own, for `eval improve` evidence.
// Spec: docs/specs/2026-12-06-self-improving-harness.md §4.1
//
// Eval trials are recorded like any session, so they must be taken out or the
// proposer would read the suite's own failures twice, once as "real use".
// Sandboxed trials live under a `tmp__…` project dir (their project is a
// tmpdir), but unsandboxed trajectory trials run in the repo itself and look
// exactly like a user session. Those are excluded by id: every trial's
// `sessionId` is in `eval_runs.jsonl` or an `eval-ab/*.json` report.
//
// Ids are not enough (found 2026-12-07: 391 of 573 "real" sessions with
// signals were not): older trials predate id recording, and the eval
// runner's own unit tests write sessions under fake providers into the real
// store. So a session is also skipped when its provider is a test fake or
// its first user message is word for word an eval case's prompt.
// =============================================================================

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const SESSION_ID = /"sessionId"\s*:\s*"([^"]+)"/g;

/** Session ids of every recorded eval trial, from run history and A/B reports. */
export function evalSessionIds(home = path.join(os.homedir(), ".freecode")): Set<string> {
  const files = [path.join(home, "eval_runs.jsonl")];
  const abDir = path.join(home, "eval-ab");
  if (fs.existsSync(abDir)) {
    for (const f of fs.readdirSync(abDir)) if (f.endsWith(".json")) files.push(path.join(abDir, f));
  }
  const ids = new Set<string>();
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    for (const m of fs.readFileSync(file, "utf-8").matchAll(SESSION_ID)) ids.add(m[1]);
  }
  return ids;
}

export interface RealSessionQuery {
  sinceMs: number;
  exclude: ReadonlySet<string>;
  /** Most recent first, at most this many. */
  limit: number;
  sessionsRoot?: string;
  /** Eval case prompts; a session that opens with one is a trial. */
  casePrompts?: ReadonlySet<string>;
}

/** Providers the eval runner's unit tests register (`leakfake`, `timeout-fake`, …). */
const FAKE_PROVIDER = /fake$/;

/** Ids of the user's own sessions updated since `sinceMs`, newest first. */
export function recentRealSessions(q: RealSessionQuery): string[] {
  const root = q.sessionsRoot ?? path.join(os.homedir(), ".freecode", "sessions");
  if (!fs.existsSync(root)) return [];
  const found: Array<{ id: string; updatedAt: number }> = [];
  for (const project of fs.readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory() || project.name.startsWith("tmp__")) continue;
    const projectDir = path.join(root, project.name);
    for (const entry of fs.readdirSync(projectDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || q.exclude.has(entry.name)) continue;
      const dir = path.join(projectDir, entry.name);
      const meta = readMeta(path.join(dir, "meta.json"));
      if (meta?.updatedAt === undefined || meta.updatedAt < q.sinceMs) continue;
      if (meta.provider && FAKE_PROVIDER.test(meta.provider)) continue;
      if (q.casePrompts?.size && q.casePrompts.has(firstUserText(dir) ?? "")) continue;
      found.push({ id: entry.name, updatedAt: meta.updatedAt });
    }
  }
  return found
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, q.limit)
    .map((s) => s.id);
}

function readMeta(metaPath: string): { updatedAt?: number; provider?: string } | undefined {
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { updatedAt?: unknown; provider?: unknown };
    return {
      updatedAt: typeof meta.updatedAt === "number" ? meta.updatedAt : undefined,
      provider: typeof meta.provider === "string" ? meta.provider : undefined,
    };
  } catch {
    return undefined;
  }
}

/** The session's opening prompt: the first line of `messages.jsonl` is always it. */
function firstUserText(dir: string): string | undefined {
  try {
    const fd = fs.openSync(path.join(dir, "messages.jsonl"), "r");
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const first = JSON.parse(buf.subarray(0, n).toString("utf-8").split("\n")[0]) as {
      role?: string;
      parts?: Array<{ type?: string; content?: string }>;
    };
    if (first.role !== "user") return undefined;
    return first.parts?.find((p) => p.type === "text")?.content?.trim();
  } catch {
    return undefined;
  }
}
