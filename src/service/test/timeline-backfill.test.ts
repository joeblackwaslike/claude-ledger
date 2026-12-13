import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { backfillOffsets } from "../src/timeline/backfill";

const line = (n: number, out: number, text = "") =>
  JSON.stringify({
    type: "assistant",
    timestamp: `2026-11-08T08:45:0${n}.000Z`,
    requestId: `req_${n}`,
    message: {
      id: `msg_${n}`,
      model: "claude-sonnet-5-5",
      usage: { input_tokens: 1, output_tokens: out, cache_read_input_tokens: 2 },
      content: [{ type: "text", text }],
    },
  });

let dir: string;
let root: string;
let ledger: Ledger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-backfill-"));
  root = join(dir, "projects");
  mkdirSync(join(root, "proj"), { recursive: true });
  ledger = new Ledger(join(dir, "l.db"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rows = () =>
  ledger.db
    .query("SELECT dedupe_key, output, file, line_offset FROM usage ORDER BY dedupe_key")
    .all() as Array<{
    dedupe_key: string;
    output: number;
    file: string | null;
    line_offset: number | null;
  }>;
const nullOut = () => ledger.db.exec("UPDATE usage SET file = NULL, line_offset = NULL");
const write = (name: string, lines: string[]) => {
  const f = join(root, "proj", name);
  writeFileSync(f, `${lines.join("\n")}\n`);
  return f;
};

describe("backfillOffsets", () => {
  test("fills file and offset for rows ingested before the columns existed", async () => {
    const f = write("s1.jsonl", [line(1, 10, "héllo wörld ✓"), line(2, 20), line(3, 30, "日本語")]);
    await ingestFile(ledger, f, {});
    const fresh = rows();
    nullOut();
    const res = await backfillOffsets(ledger, { root, yieldMs: 0 });
    expect(res).toEqual({ files: 1, rows: 3 });
    expect(rows()).toEqual(fresh);
    expect(fresh.every((r) => r.file === f && r.line_offset !== null)).toBe(true);
  });

  test("skips files that no longer exist and leaves their rows null", async () => {
    const f = write("s2.jsonl", [line(1, 10)]);
    await ingestFile(ledger, f, {});
    nullOut();
    unlinkSync(f);
    expect(await backfillOffsets(ledger, { root, yieldMs: 0 })).toEqual({ files: 0, rows: 0 });
    expect(rows().every((r) => r.file === null && r.line_offset === null)).toBe(true);
  });

  test("runs once", async () => {
    const f = write("s3.jsonl", [line(1, 10)]);
    await ingestFile(ledger, f, {});
    nullOut();
    expect(ledger.offsetsBackfilled()).toBe(false);
    await backfillOffsets(ledger, { root, yieldMs: 0 });
    expect(ledger.offsetsBackfilled()).toBe(true);
    expect(await backfillOffsets(ledger, { root, yieldMs: 0 })).toEqual({ files: 0, rows: 0 });
  });

  test("does not overwrite offsets that are already set", async () => {
    const f = write("s4.jsonl", [line(1, 10), line(2, 20)]);
    await ingestFile(ledger, f, {});
    ledger.db.exec(
      "UPDATE usage SET file = 'live', line_offset = 7 WHERE dedupe_key LIKE 'msg_1%'",
    );
    ledger.db.exec(
      "UPDATE usage SET file = NULL, line_offset = NULL WHERE dedupe_key LIKE 'msg_2%'",
    );
    const res = await backfillOffsets(ledger, { root, yieldMs: 0 });
    expect(res.rows).toBe(1);
    const [a, b] = rows();
    expect(a).toMatchObject({ file: "live", line_offset: 7 });
    expect(b?.file).toBe(f);
  });

  test("equal-output duplicate lines: the first line with the max output wins", async () => {
    const first = line(1, 10);
    const f = write("s5.jsonl", [line(2, 5), first, first, line(3, 1)]);
    await ingestFile(ledger, f, {});
    nullOut();
    await backfillOffsets(ledger, { root, yieldMs: 0 });
    const r = rows().find((x) => x.dedupe_key.startsWith("msg_1"));
    expect(r?.line_offset).toBe(Buffer.byteLength(`${line(2, 5)}\n`));
  });

  test("a file appended during backfill keeps totals unchanged", async () => {
    const f = write("s6.jsonl", [line(1, 10), line(2, 20)]);
    await ingestFile(ledger, f, {});
    nullOut();
    const before = rows().map((r) => r.output);
    appendFileSync(f, `${line(3, 99)}\n${line(1, 500)}\n`);
    await backfillOffsets(ledger, { root, yieldMs: 0 });
    expect(rows().map((r) => r.output)).toEqual(before);
  });

  test("an unreadable file does not stop later files and the flag is set", async () => {
    const bad = write("a-bad.jsonl", [line(1, 10)]);
    const good = write("b-good.jsonl", [line(2, 20)]);
    await ingestFile(ledger, bad, {});
    await ingestFile(ledger, good, {});
    nullOut();
    chmodSync(bad, 0o000);
    const logs: string[] = [];
    try {
      const res = await backfillOffsets(ledger, { root, yieldMs: 0, log: (m) => logs.push(m) });
      expect(res.rows).toBe(1);
    } finally {
      chmodSync(bad, 0o600);
    }
    expect(ledger.offsetsBackfilled()).toBe(true);
    expect(rows().find((r) => r.dedupe_key.startsWith("msg_2"))?.file).toBe(good);
    expect(logs.join()).toContain("EACCES");
  });

  test("matches a row whose output is NULL", async () => {
    const noOut = JSON.parse(line(1, 0));
    delete noOut.message.usage.output_tokens;
    const f = write("s7.jsonl", [JSON.stringify(noOut)]);
    await ingestFile(ledger, f, {});
    expect(rows()[0]?.output).toBeNull();
    nullOut();
    expect((await backfillOffsets(ledger, { root, yieldMs: 0 })).rows).toBe(1);
    expect(rows()[0]?.file).toBe(f);
  });
});
