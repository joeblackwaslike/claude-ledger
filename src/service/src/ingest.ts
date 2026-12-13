import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import type { Ledger } from "./ledger";
import { projectOf } from "./project";
import { markNoRequestGrown } from "./startup/profile";
import { type LineCtx, type ParseResult, parseLine } from "./transcript";
import { workKind } from "./work-kind";

export type IngestOpts = {
  chunkBytes?: number;
};

type Usage = Extract<ParseResult, { kind: "usage" }>;

const CHUNK_BYTES = 1024 * 1024;
const HEAD_BYTES = 64 * 1024;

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

async function readRange(file: string, from: number, to: number): Promise<Buffer> {
  return Buffer.from(await Bun.file(file).slice(from, to).arrayBuffer());
}

function userText(raw: unknown): string | null {
  const content = (raw as { message?: { content?: unknown } })?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const block = content.find((b) => b?.type === "text" && typeof b.text === "string");
    return block ? block.text : null;
  }
  return null;
}

async function firstPromptOf(file: string, size: number): Promise<string | null> {
  const head = (await readRange(file, 0, Math.min(size, HEAD_BYTES))).toString("utf8");
  for (const text of head.split("\n")) {
    if (!text.includes('"type":"user"')) continue;
    try {
      const raw = JSON.parse(text) as { type?: unknown };
      if (raw.type !== "user") continue;
      const t = userText(raw);
      if (t) return t;
    } catch {}
  }
  return null;
}

const CWD_FIELD = /"cwd":"((?:\\.|[^"\\])*)"/;

/** Path of the main transcript for a session or one of its subagent transcripts. */
export function mainTranscriptOf(file: string, ctx: LineCtx): string {
  return ctx.agentId ? join(dirname(dirname(dirname(file))), `${ctx.sessionId}.jsonl`) : file;
}

/** First working directory recorded in a session's main transcript: where the session was launched. */
export async function sessionCwdOf(mainFile: string): Promise<string | null> {
  let size: number;
  try {
    size = statSync(mainFile).size;
  } catch {
    return null;
  }
  const head = (await readRange(mainFile, 0, Math.min(size, HEAD_BYTES))).toString("utf8");
  for (const text of head.split("\n")) {
    if (!text.includes('"cwd"')) continue;
    try {
      const cwd = (JSON.parse(text) as { cwd?: unknown }).cwd;
      if (typeof cwd === "string" && cwd) return cwd;
    } catch {
      const cut = text.match(CWD_FIELD)?.[1];
      try {
        if (cut) return JSON.parse(`"${cut}"`) as string;
      } catch {}
    }
  }
  return null;
}

type Counter = { n: number };

function recomputeWorkKind(
  ledger: Ledger,
  source: string,
  dedupeKey: string,
  sessionId: string | null,
  firstPrompt: string | null,
): void {
  const names = ledger.db
    .query("SELECT tool FROM tool_uses WHERE session_id = ? AND usage_dedupe_key = ?")
    .all(sessionId, dedupeKey) as Array<{ tool: string }>;
  ledger.db.query("UPDATE usage SET work_kind = ? WHERE source = ? AND dedupe_key = ?").run(
    workKind(
      names.map((n) => n.tool),
      firstPrompt,
    ),
    source,
    dedupeKey,
  );
}

function place(
  ledger: Ledger,
  res: Usage,
  counter: Counter,
  firstPrompt: string | null,
  sessionProject: string | null,
  file: string,
  lineOffset: number,
): boolean {
  const u = res.usage;
  const prev = ledger.db
    .query("SELECT output, turn_index FROM usage WHERE source = ? AND dedupe_key = ?")
    .get(u.source, u.dedupeKey) as { output: number | null; turn_index: number | null } | null;
  if (prev && (u.output ?? -1) <= (prev.output ?? -1)) {
    if (res.tools.length === 0) return false;
    for (const t of res.tools) ledger.insertToolUse(t);
    recomputeWorkKind(ledger, u.source, u.dedupeKey, u.sessionId, firstPrompt);
    return false;
  }
  const turnIndex = prev?.turn_index ?? counter.n++;
  const repo = u.project ? projectOf(u.project) : null;
  ledger.upsertUsage({
    ...u,
    project: sessionProject ?? repo,
    pr: null,
    workKind: workKind(
      res.tools.map((t) => t.tool),
      firstPrompt,
    ),
    turnIndex,
    file,
    lineOffset,
    kind: turnIndex === 0 ? "startup" : "turn",
  });
  for (let i = 0; i < res.unknownTools; i++) ledger.countUnknown("tool_use");
  for (const t of res.tools) ledger.insertToolUse(t);
  if (prev || res.tools.length > 0) {
    recomputeWorkKind(ledger, u.source, u.dedupeKey, u.sessionId, firstPrompt);
  }
  return true;
}

export async function ingestFile(
  ledger: Ledger,
  file: string,
  opts: IngestOpts,
): Promise<{ rows: number; unknown: number }> {
  const chunk = opts.chunkBytes ?? CHUNK_BYTES;
  const stat = statSync(file);
  const size = stat.size;
  const stored = ledger.getOffset(file);
  let pos = stored && stored.offset <= size ? stored.offset : 0;
  if (pos >= size) return { rows: 0, unknown: 0 };

  const ctx = ctxForPath(file);
  const counter: Counter = {
    n: (
      ledger.db
        .query(
          "SELECT count(*) AS n FROM usage WHERE source = 'transcript' AND session_id = ? AND agent_id IS ?",
        )
        .get(ctx.sessionId, ctx.agentId) as { n: number }
    ).n,
  };
  const home = await sessionCwdOf(mainTranscriptOf(file, ctx));
  const sessionProject = home ? projectOf(home) : null;
  let firstPrompt: string | null | undefined;
  let rows = 0;
  let unknown = 0;
  let len = chunk;

  while (pos < size) {
    const buf = await readRange(file, pos, Math.min(pos + len, size));
    const end = buf.lastIndexOf(0x0a) + 1;
    if (end === 0) {
      if (pos + len >= size) break;
      len *= 2;
      continue;
    }
    len = chunk;
    const results: ParseResult[] = [];
    const offsets: number[] = [];
    let lineStart = pos;
    for (const text of buf.subarray(0, end).toString("utf8").split("\n")) {
      if (text.trim()) {
        results.push(parseLine(text, ctx));
        offsets.push(lineStart);
      }
      lineStart += Buffer.byteLength(text, "utf8") + 1;
    }
    if (firstPrompt === undefined && results.some((r) => r.kind === "usage")) {
      firstPrompt = await firstPromptOf(file, size);
    }
    const nextPos = pos + end;
    const startRows = rows;
    const startUnknown = unknown;
    try {
      ledger.transaction(() => {
        for (const [i, r] of results.entries()) {
          if (r.kind === "skip") continue;
          if (r.kind === "unknown") {
            unknown++;
            ledger.countUnknown(r.shape);
            continue;
          }
          if (
            !place(ledger, r, counter, firstPrompt ?? null, sessionProject, file, offsets[i] ?? pos)
          )
            continue;
          rows++;
          unknown += r.unknownTools;
        }
        markNoRequestGrown(ledger, ctx.sessionId, ctx.agentId);
        ledger.setOffset(file, nextPos, Math.floor(stat.mtimeMs));
      });
    } catch (e) {
      rows = startRows;
      unknown = startUnknown;
      throw e;
    }
    pos = nextPos;
  }
  return { rows, unknown };
}

const isGone = (e: unknown) => {
  const code = (e as { code?: string })?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};
const entries = (dir: string, recursive = false, onUnreadable?: (e: unknown) => void): string[] => {
  try {
    return readdirSync(dir, { recursive, encoding: "utf8" });
  } catch (e) {
    if (isGone(e)) return [];
    if (!onUnreadable) throw e;
    onUnreadable(e);
    return [];
  }
};

export type WalkOpts = {
  /** Folders opened between turns given back to the event loop. */
  yieldEvery?: number;
  /** Called for a folder below the root that exists but cannot be read; the walk skips it. */
  onUnreadable?: (e: unknown) => void;
};
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Lists `<project>/<session>.jsonl` and every transcript under `<project>/<session>/subagents`.
 * Only `subagents` is opened inside a session folder, because the rest (tool-results above all)
 * holds no transcripts and dominates the folder count. Yields to the event loop as it goes so
 * the socket keeps answering during the walk. An unreadable root throws; an unreadable folder
 * below it is reported and skipped.
 */
export async function transcriptFiles(root: string, opts: WalkOpts = {}): Promise<string[]> {
  const { yieldEvery = 200, onUnreadable } = opts;
  const out: string[] = [];
  let opened = 0;
  const pace = async () => {
    if (++opened % yieldEvery === 0) await nextTurn();
  };
  for (const project of entries(root)) {
    const dir = join(root, project);
    if (project.endsWith(".jsonl")) out.push(dir);
    for (const e of entries(dir, false, onUnreadable)) {
      if (e.endsWith(".jsonl")) out.push(join(dir, e));
      else if (!e.includes(".")) {
        const sub = join(dir, e, "subagents");
        for (const f of entries(sub, true, onUnreadable))
          if (f.endsWith(".jsonl")) out.push(join(sub, f));
        await pace();
      }
    }
    await pace();
  }
  return out;
}

/** Pairs each file with its mtime, skipping files that vanished; yields every `yieldEvery` files. */
export async function withMtimes(
  files: string[],
  stat: (f: string) => { mtimeMs: number } = statSync,
  yieldEvery = 500,
): Promise<{ f: string; m: number }[]> {
  const out: { f: string; m: number }[] = [];
  for (const [i, f] of files.entries()) {
    try {
      out.push({ f, m: stat(f).mtimeMs });
    } catch (e) {
      if (!isGone(e)) throw e;
    }
    if ((i + 1) % yieldEvery === 0) await nextTurn();
  }
  return out;
}

export async function newestFirst(
  files: string[],
  stat: (f: string) => { mtimeMs: number } = statSync,
  yieldEvery = 500,
): Promise<string[]> {
  const out = await withMtimes(files, stat, yieldEvery);
  return out.sort((a, b) => b.m - a.m).map((x) => x.f);
}

export async function backfillBatches(
  root: string,
  onUnreadable: (e: unknown) => void,
  size = 25,
): Promise<string[][]> {
  const files = await newestFirst(await transcriptFiles(root, { onUnreadable }));
  const out: string[][] = [];
  for (let i = 0; i < files.length; i += size) out.push(files.slice(i, i + size));
  return out;
}

/**
 * Re-files stored transcript rows under each session's launch project. Returns the number of rows changed.
 * `pr` is left as stored: it belongs to the repo the row's branch lives in, not the session's project.
 */
export async function reattributeProjects(ledger: Ledger, root: string): Promise<number> {
  const homes: Array<[string, string]> = [];
  for (const f of await transcriptFiles(root)) {
    if (relative(root, f).split(sep).includes("subagents")) continue;
    const home = await sessionCwdOf(f);
    if (home) homes.push([basename(f, ".jsonl"), projectOf(home)]);
  }
  let changed = 0;
  ledger.transaction(() => {
    const update = ledger.db.query(
      "UPDATE usage SET project = ?1 WHERE source = 'transcript' AND session_id = ?2 AND project IS NOT ?1",
    );
    for (const [sessionId, project] of homes) changed += update.run(project, sessionId).changes;
  });
  return changed;
}

export async function backfill(
  ledger: Ledger,
  root: string,
  opts: IngestOpts & { yieldEvery?: number },
): Promise<void> {
  const every = opts.yieldEvery ?? 5;
  let i = 0;
  for (const f of await newestFirst(await transcriptFiles(root))) {
    await ingestFile(ledger, f, opts);
    if (++i % every === 0) await Bun.sleep(0);
  }
}
