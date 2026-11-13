import { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Ledger } from "../src/ledger";
import { T } from "../src/thresholds";
import { type CountedRow, countedRows, norm19, rowWeight } from "../src/weights";

const BUCKET_MS = T.windowMin * 6e4;
const DAY = 864e5;
const NOISE_MARGIN_MS = 60 * 6e4;
const out = new URL("../test/fixtures/runaway-session.json", import.meta.url).pathname;

const db = new Database(join(homedir(), ".claude/quota-ledger/ledger.db"), { readonly: true });
const to = new Date().toISOString();
const from = new Date(Date.now() - T.p95LookbackDays * DAY).toISOString();
const rows = countedRows({ db } as Ledger, from, to).filter((r) => r.sessionId);

const epoch = (r: CountedRow) => Date.parse(`${norm19(r.ts)}Z`);
const bucketTotals = new Map<string, { w: number; bucket: number; session: string }>();
for (const r of rows) {
  const bucket = Math.floor(epoch(r) / BUCKET_MS);
  const k = `${r.sessionId}|${bucket}`;
  const cur = bucketTotals.get(k) ?? { w: 0, bucket, session: r.sessionId as string };
  cur.w += rowWeight(r);
  bucketTotals.set(k, cur);
}
const peak = [...bucketTotals.values()].sort((a, b) => b.w - a.w)[0];
if (!peak) throw new Error("no usage in ledger");

const peakEnd = (peak.bucket + 1) * BUCKET_MS;
const PEER_SAMPLE = 4;
const ids = new Map<string, string | null>([[peak.session, "s1"]]);
let kept = 1;
let seen = 0;
const sid = (s: string): string | null => {
  if (ids.has(s)) return ids.get(s) ?? null;
  const id = seen++ % PEER_SAMPLE === 0 ? `s${++kept}` : null;
  ids.set(s, id);
  return id;
};

type Out = {
  ts: string;
  session: string;
  model: string | null;
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
};
const pick = (r: CountedRow, ts: string, session: string): Out => ({
  ts,
  session,
  model: r.model,
  input: r.input,
  output: r.output,
  cacheWrite5m: r.cacheWrite5m,
  cacheWrite1h: r.cacheWrite1h,
  cacheRead: r.cacheRead,
});

const result: Out[] = [];
const peers = new Map<string, Out>();
for (const r of rows) {
  const t = epoch(r);
  if (t >= peakEnd) continue;
  const session = sid(r.sessionId as string);
  if (!session) continue;
  if (r.sessionId === peak.session) {
    if (t >= peakEnd - NOISE_MARGIN_MS) result.push(pick(r, `${norm19(r.ts)}.000Z`, session));
    continue;
  }
  const bucket = Math.floor(t / BUCKET_MS);
  const k = `${session}|${bucket}|${r.model}`;
  const cur = peers.get(k);
  if (cur) {
    cur.input += r.input;
    cur.output += r.output;
    cur.cacheWrite5m += r.cacheWrite5m;
    cur.cacheWrite1h += r.cacheWrite1h;
    cur.cacheRead += r.cacheRead;
  } else {
    peers.set(k, pick(r, new Date(bucket * BUCKET_MS).toISOString(), session));
  }
}
result.push(...peers.values());
result.sort((a, b) => a.ts.localeCompare(b.ts));
await Bun.write(out, `${JSON.stringify({ rows: result })}\n`);
console.log(`wrote ${result.length} rows, ${kept} sessions to ${out}`);
