import { createReadStream } from "node:fs";
import { ctxForPath, transcriptFiles } from "../ingest";
import type { Ledger } from "../ledger";
import { parseLine } from "../transcript";

export type BackfillOpts = {
  root: string;
  batchFiles?: number;
  yieldMs?: number;
  log?: (message: string) => void;
};

type Winner = { output: number; offset: number };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function winnersOf(file: string): Promise<Map<string, Winner>> {
  const ctx = ctxForPath(file);
  const winners = new Map<string, Winner>();
  let pending: Buffer = Buffer.alloc(0);
  let base = 0;
  for await (const chunk of createReadStream(file)) {
    pending = pending.length ? Buffer.concat([pending, chunk as Buffer]) : (chunk as Buffer);
    let start = 0;
    for (let nl = pending.indexOf(0x0a, start); nl !== -1; nl = pending.indexOf(0x0a, start)) {
      const text = pending.toString("utf8", start, nl);
      if (text.trim()) {
        const res = parseLine(text, ctx);
        if (res.kind === "usage") {
          const { dedupeKey, output } = res.usage;
          const out = output ?? -1;
          const seen = winners.get(dedupeKey);
          if (!seen || out > seen.output)
            winners.set(dedupeKey, { output: out, offset: base + start });
        }
      }
      start = nl + 1;
    }
    base += start;
    pending = pending.subarray(start);
  }
  return winners;
}

/**
 * Fills `file` and `line_offset` on transcript rows ingested before those columns existed.
 * Scans each transcript's metadata only, never touches token columns, and updates only rows
 * still NULL whose stored output matches the file's first maximal line. Runs once per ledger;
 * `opts.root` is the transcripts folder.
 */
export async function backfillOffsets(
  ledger: Ledger,
  opts: BackfillOpts,
): Promise<{ files: number; rows: number }> {
  if (ledger.offsetsBackfilled()) return { files: 0, rows: 0 };
  const { batchFiles = 25, yieldMs = 50 } = opts;
  const pendingSessions = new Set(
    (
      ledger.db
        .query("SELECT DISTINCT session_id FROM usage WHERE source = 'transcript' AND file IS NULL")
        .all() as Array<{ session_id: string | null }>
    ).map((r) => r.session_id),
  );
  const update = ledger.db.query(
    "UPDATE usage SET file = ?, line_offset = ? WHERE source = 'transcript' AND dedupe_key = ? AND coalesce(output, -1) = ? AND file IS NULL",
  );
  let files = 0;
  let rows = 0;
  let sinceYield = 0;
  for (const file of await transcriptFiles(opts.root)) {
    if (!pendingSessions.has(ctxForPath(file).sessionId)) continue;
    let winners: Map<string, Winner>;
    try {
      winners = await winnersOf(file);
    } catch (e) {
      if ((e as { code?: string })?.code !== "ENOENT")
        opts.log?.(
          `claude-ledger: offset backfill skipped a file (${(e as { code?: string })?.code ?? (e instanceof Error ? e.name : "unknown")})`,
        );
      continue;
    }
    let changed = 0;
    ledger.transaction(() => {
      for (const [key, w] of winners) {
        changed += update.run(file, w.offset, key, w.output).changes;
      }
    });
    if (changed > 0) {
      files++;
      rows += changed;
    }
    if (++sinceYield >= batchFiles) {
      sinceYield = 0;
      await sleep(yieldMs);
    }
  }
  ledger.markOffsetsBackfilled();
  return { files, rows };
}
