import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Ledger } from "./ledger";
import { cachedPr, type PrLookup } from "./pr";
import { projectOf } from "./project";
import { type LineCtx, parseLine } from "./transcript";
import type { UsageRow } from "./types";
import { workKind } from "./work-kind";

export type IngestOpts = { prLookup: PrLookup };

export function ctxForPath(file: string): LineCtx {
  const dir = dirname(file);
  const name = basename(file, ".jsonl");
  if (basename(dir) !== "subagents") {
    return {
      sessionId: name,
      agentId: null,
      parentSessionId: null,
      agentType: null,
      spawnDepth: null,
    };
  }
  const sessionId = basename(dirname(dir));
  let agentType: string | null = null;
  let spawnDepth: number | null = null;
  try {
    const meta = JSON.parse(readFileSync(join(dir, `${name}.meta.json`), "utf8")) as {
      agentType?: unknown;
      spawnDepth?: unknown;
    };
    if (typeof meta.agentType === "string") agentType = meta.agentType;
    if (typeof meta.spawnDepth === "number") spawnDepth = meta.spawnDepth;
  } catch {}
  return {
    sessionId,
    agentId: name.replace(/^agent-/, ""),
    parentSessionId: sessionId,
    agentType,
    spawnDepth,
  };
}

function place(ledger: Ledger, u: UsageRow, tools: string[], opts: IngestOpts): boolean {
  const prev = ledger.db
    .query("SELECT output, turn_index FROM usage WHERE source = ? AND dedupe_key = ?")
    .get(u.source, u.dedupeKey) as { output: number | null; turn_index: number | null } | null;
  if (prev && (u.output ?? -1) <= (prev.output ?? -1)) return false;
  const turnIndex =
    prev?.turn_index ??
    (
      ledger.db
        .query("SELECT count(*) AS n FROM usage WHERE session_id = ? AND agent_id IS ?")
        .get(u.sessionId, u.agentId) as { n: number }
    ).n;
  const repo = u.project ? projectOf(u.project) : null;
  ledger.upsertUsage({
    ...u,
    project: repo,
    pr: u.branch && repo ? cachedPr(ledger, opts.prLookup, u.branch, repo) : null,
    workKind: workKind(tools, null),
    turnIndex,
    kind: turnIndex === 0 ? "startup" : "turn",
  });
  return true;
}

export function ingestFile(
  ledger: Ledger,
  file: string,
  opts: IngestOpts,
): { rows: number; unknown: number } {
  const stat = statSync(file);
  const stored = ledger.getOffset(file);
  const start = stored && stored.offset <= stat.size ? stored.offset : 0;
  const buf = Buffer.from(readFileSync(file)).subarray(start);
  const end = buf.lastIndexOf(0x0a) + 1;
  if (end === 0) return { rows: 0, unknown: 0 };
  const ctx = ctxForPath(file);
  let rows = 0;
  let unknown = 0;
  ledger.transaction(() => {
    for (const text of buf.subarray(0, end).toString("utf8").split("\n")) {
      if (!text.trim()) continue;
      const res = parseLine(text, ctx);
      if (res.kind === "skip") continue;
      if (res.kind === "unknown") {
        unknown++;
        ledger.countUnknown(res.shape);
        continue;
      }
      for (let i = 0; i < res.unknownTools; i++) ledger.countUnknown("tool_use");
      unknown += res.unknownTools;
      if (
        !place(
          ledger,
          res.usage,
          res.tools.map((t) => t.tool),
          opts,
        )
      )
        continue;
      rows++;
      for (const t of res.tools) ledger.insertToolUse(t);
    }
    ledger.setOffset(file, start + end, Math.floor(stat.mtimeMs));
  });
  return { rows, unknown };
}

function walk(root: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith(".jsonl")) out.push(p);
  }
  return out;
}

export async function backfill(ledger: Ledger, root: string, opts: IngestOpts): Promise<void> {
  const files = walk(root)
    .map((f) => ({ f, m: statSync(f).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  for (const { f } of files) ingestFile(ledger, f, opts);
}
