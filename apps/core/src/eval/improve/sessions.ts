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
}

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
      const updatedAt = readUpdatedAt(path.join(projectDir, entry.name, "meta.json"));
      if (updatedAt !== undefined && updatedAt >= q.sinceMs) found.push({ id: entry.name, updatedAt });
    }
  }
  return found
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, q.limit)
    .map((s) => s.id);
}

function readUpdatedAt(metaPath: string): number | undefined {
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { updatedAt?: unknown };
    return typeof meta.updatedAt === "number" ? meta.updatedAt : undefined;
  } catch {
    return undefined;
  }
}
