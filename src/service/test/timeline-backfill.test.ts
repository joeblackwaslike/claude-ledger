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
    expect(res).toEqual({ files: 1, rows: 3, skipped: 0 });
    expect(rows()).toEqual(fresh);
    expect(fresh.every((r) => r.file === f && r.line_offset !== null)).toBe(true);
  });

  test("skips files that no longer exist and leaves their rows null", async () => {
    const f = write("s2.jsonl", [line(1, 10)]);
    await ingestFile(ledger, f, {});
    nullOut();
    unlinkSync(f);
    expect(await backfillOffsets(ledger, { root, yieldMs: 0 })).toEqual({
      files: 0,
      rows: 0,
      skipped: 0,
    });
    expect(rows().every((r) => r.file === null && r.line_offset === null)).toBe(true);
  });

  test("a line repeated in another session's file does not fill this session's row", async () => {
    const own = write("s3.jsonl", [line(1, 10)]);
    const other = write("s4.jsonl", [line(1, 10), line(2, 20)]);
    await ingestFile(ledger, own, {});
    await ingestFile(ledger, other, {});
    nullOut();
    unlinkSync(own);
    await backfillOffsets(ledger, { root, yieldMs: 0 });
    const byKey = Object.fromEntries(rows().map((r) => [r.dedupe_key, r.file]));
    expect(Object.values(byKey)).toEqual([null, other]);
  });

  test("a second run with nothing NULL walks no files", async () => {
    const f = write("s3.jsonl", [line(1, 10)]);
    await ingestFile(ledger, f, {});
    nullOut();
    await backfillOffsets(ledger, { root, yieldMs: 0 });
    const locked = join(root, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    const logs: string[] = [];
    try {
      const res = await backfillOffsets(ledger, { root, yieldMs: 0, log: (m) => logs.push(m) });
      expect(res).toEqual({ files: 0, rows: 0, skipped: 0 });
    } finally {
      chmodSync(locked, 0o700);
    }
    expect(logs).toEqual([]);
  });

  test("rows NULLed after a completed run are refilled by the next run", async () => {
    const f = write("s3b.jsonl", [line(1, 10)]);
    await ingestFile(ledger, f, {});
    nullOut();
    await backfillOffsets(ledger, { root, yieldMs: 0 });
    nullOut();
    expect(await backfillOffsets(ledger, { root, yieldMs: 0 })).toEqual({
      files: 1,
      rows: 1,
      skipped: 0,
    });
    expect(rows()[0]?.file).toBe(f);
  });

  test("a missing transcripts root does not lose later runs", async () => {
    const f = write("s3c.jsonl", [line(1, 10)]);
    await ingestFile(ledger, f, {});
    nullOut();
    const missing = join(dir, "absent");
    expect((await backfillOffsets(ledger, { root: missing, yieldMs: 0 })).rows).toBe(0);
    expect((await backfillOffsets(ledger, { root, yieldMs: 0 })).rows).toBe(1);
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

  test.skipIf(process.getuid?.() === 0)(
    "an unreadable file does not stop later files",
    async () => {
      const bad = write("a-bad.jsonl", [line(1, 10)]);
      const good = write("b-good.jsonl", [line(2, 20)]);
      await ingestFile(ledger, bad, {});
      await ingestFile(ledger, good, {});
      nullOut();
      chmodSync(bad, 0o000);
      const logs: string[] = [];
      try {
        const res = await backfillOffsets(ledger, { root, yieldMs: 0, log: (m) => logs.push(m) });
        expect(res).toEqual({ files: 1, rows: 1, skipped: 1 });
      } finally {
        chmodSync(bad, 0o600);
      }
      expect(rows().find((r) => r.dedupe_key.startsWith("msg_2"))?.file).toBe(good);
      expect(logs.join()).toContain("EACCES");
      expect(logs.join()).toContain("session a-bad");
      expect(logs.join()).not.toContain(bad);
      expect(logs.at(-1)).toBe(
        "claude-ledger: offset backfill filled 1 rows from 1 files, skipped 1",
      );
    },
  );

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

  test.skipIf(process.getuid?.() === 0)(
    "an unreadable folder is skipped and others are filled",
    async () => {
      const locked = join(root, "locked");
      mkdirSync(locked);
      const good = write("g.jsonl", [line(1, 10)]);
      await ingestFile(ledger, good, {});
      nullOut();
      chmodSync(locked, 0o000);
      const logs: string[] = [];
      try {
        const res = await backfillOffsets(ledger, { root, yieldMs: 0, log: (m) => logs.push(m) });
        expect(res).toEqual({ files: 1, rows: 1, skipped: 1 });
      } finally {
        chmodSync(locked, 0o700);
      }
      expect(rows()[0]?.file).toBe(good);
      expect(logs.join()).toContain("unreadable folder");
    },
  );

  test("large files, straddling lines and a line over 64 KB agree with live ingest", async () => {
    const lines: string[] = [];
    for (let i = 1; i <= 400; i++) {
      lines.push(line(i % 10, i, "é日本語🙂 ".repeat(1 + (i % 17) * 3)));
    }
    lines.splice(150, 0, line(7, 900, "x".repeat(70_000)));
    lines.splice(300, 0, line(8, 901, "ü".repeat(40_000)));
    const f = write("big.jsonl", lines);
    await ingestFile(ledger, f, {});
    const live = rows();
    nullOut();
    await backfillOffsets(ledger, { root, yieldMs: 0 });
    expect(rows()).toEqual(live);
    expect(live.every((r) => r.line_offset !== null)).toBe(true);
  });

  test("a subagent transcript is backfilled and agrees with live ingest", async () => {
    const sub = join(root, "proj", "sess-9", "subagents");
    mkdirSync(sub, { recursive: true });
    const f = join(sub, "agent-abc.jsonl");
    writeFileSync(f, `${[line(1, 10, "héllo"), line(2, 20)].join("\n")}\n`);
    await ingestFile(ledger, f, {});
    const live = rows();
    nullOut();
    expect((await backfillOffsets(ledger, { root, yieldMs: 0 })).rows).toBe(2);
    expect(rows()).toEqual(live);
    expect(live.every((r) => r.file === f)).toBe(true);
  });

  test("token columns are unchanged by the backfill", async () => {
    const f = write("tok.jsonl", [line(1, 10, "é"), line(2, 20), line(1, 30)]);
    await ingestFile(ledger, f, {});
    const snapshot = () =>
      ledger.db
        .query(
          "SELECT source, dedupe_key, ts, input, output, cache_write_5m, cache_write_1h, cache_read, model, exact, cost_usd, kind, session_id, agent_id, parent_session_id, agent_type, spawn_depth, project, branch, pr, work_kind, turn_index FROM usage ORDER BY dedupe_key",
        )
        .all();
    const before = snapshot();
    nullOut();
    await backfillOffsets(ledger, { root, yieldMs: 0 });
    expect(snapshot()).toEqual(before);
  });

  test("a live ingest between files keeps its offset and a stale row stays NULL", async () => {
    const first = write("a-first.jsonl", [line(1, 10)]);
    const second = write("b-second.jsonl", [line(2, 20)]);
    const third = write("c-third.jsonl", [line(3, 30)]);
    for (const f of [first, second, third]) await ingestFile(ledger, f, {});
    nullOut();
    appendFileSync(third, `${line(3, 300)}\n`);
    const run = backfillOffsets(ledger, { root, batchFiles: 1, yieldMs: 300 });
    for (let i = 0; i < 100 && !rows().some((r) => r.file === first); i++) await Bun.sleep(5);
    expect(rows().some((r) => r.file === first)).toBe(true);
    appendFileSync(second, `${line(2, 200)}\n`);
    await ingestFile(ledger, second, {});
    const afterLive = rows().find((r) => r.dedupe_key.startsWith("msg_2"));
    expect(afterLive).toMatchObject({ file: second, output: 200 });
    await run;
    const final = rows();
    expect(final.find((r) => r.dedupe_key.startsWith("msg_2"))).toEqual(afterLive);
    expect(final.find((r) => r.dedupe_key.startsWith("msg_3"))).toMatchObject({
      output: 30,
      file: null,
      line_offset: null,
    });
  });
});
