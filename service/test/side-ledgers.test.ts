import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import {
  importClaudeMem,
  importInbox,
  importModelCalls,
  recordEnvelope,
} from "../src/side-ledgers";

const tmp = () => mkdtempSync(join(tmpdir(), "side-"));
const rows = (l: Ledger, source: string) =>
  l.db.query("SELECT * FROM usage WHERE source = ? ORDER BY ts, dedupe_key").all(source) as Record<
    string,
    unknown
  >[];

test("importClaudeMem imports once and advances the watermark", () => {
  const dir = tmp();
  const path = join(dir, "cm.db");
  const cm = new Database(path);
  cm.exec(
    "CREATE TABLE observations (id INTEGER PRIMARY KEY, discovery_tokens INTEGER, created_at_epoch INTEGER)",
  );
  cm.run("INSERT INTO observations VALUES (1, 100, 1794378957500), (2, 250, 1794378965687)");
  const l = new Ledger(join(dir, "l.db"));
  expect(importClaudeMem(l, path)).toBe(2);
  expect(importClaudeMem(l, path)).toBe(0);
  const r = rows(l, "claude-mem");
  expect(r).toHaveLength(2);
  expect(r[0]).toMatchObject({
    dedupe_key: "obs:1",
    input: 100,
    output: null,
    exact: 0,
    ts: "2026-11-11T06:35:57.500Z",
  });
  cm.run("INSERT INTO observations VALUES (3, 7, 1794378999000)");
  expect(importClaudeMem(l, path)).toBe(1);
  expect(importClaudeMem(l, join(dir, "missing.db"))).toBe(0);
});

test("importModelCalls imports once by rowid", () => {
  const dir = tmp();
  const path = join(dir, "m.db");
  const m = new Database(path);
  m.exec(
    "CREATE TABLE model_calls (ts TEXT NOT NULL, model TEXT NOT NULL, purpose TEXT NOT NULL, cost_usd REAL)",
  );
  m.run("INSERT INTO model_calls VALUES ('2026-11-11T01:00:00.000Z', 'haiku', 'label', 0.5)");
  m.run("INSERT INTO model_calls VALUES ('2026-11-11T02:00:00.000Z', 'sonnet', 'extract', NULL)");
  const l = new Ledger(join(dir, "l.db"));
  expect(importModelCalls(l, path)).toBe(2);
  expect(importModelCalls(l, path)).toBe(0);
  const r = rows(l, "mistake-mining");
  expect(r[0]).toMatchObject({
    dedupe_key: "2026-11-11T01:00:00.000Z|1",
    cost_usd: 0.5,
    input: null,
    output: null,
    exact: 0,
    model: "haiku",
  });
  expect(r[1]).toMatchObject({ cost_usd: null });
});

const fixture = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/envelope.json"), "utf8"));

test("recordEnvelope stores exact counts from a real envelope", () => {
  const l = new Ledger(join(tmp(), "l.db"));
  recordEnvelope(l, fixture, "mistake-mining:label");
  const [r] = rows(l, "mistake-mining:label");
  expect(r).toMatchObject({
    exact: 1,
    input: fixture.usage.input_tokens,
    output: fixture.usage.output_tokens,
    cache_write_5m: fixture.usage.cache_creation.ephemeral_5m_input_tokens,
    cache_write_1h: fixture.usage.cache_creation.ephemeral_1h_input_tokens,
    cache_read: fixture.usage.cache_read_input_tokens,
    cost_usd: fixture.total_cost_usd,
    dedupe_key: fixture.uuid,
    model: Object.keys(fixture.modelUsage)[0],
  });
});

test("recordEnvelope falls back to cache_creation_input_tokens without a breakdown", () => {
  const l = new Ledger(join(tmp(), "l.db"));
  recordEnvelope(
    l,
    { usage: { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 9 } },
    "x",
  );
  expect(rows(l, "x")[0]).toMatchObject({ cache_write_5m: 9, cache_write_1h: 0, cost_usd: null });
});

test("malformed envelopes write nothing and do not throw", () => {
  const l = new Ledger(join(tmp(), "l.db"));
  for (const bad of [null, "str", 5, [], {}, { usage: null }, { usage: "x" }, { usage: {} }]) {
    expect(() => recordEnvelope(l, bad, "x")).not.toThrow();
  }
  expect(rows(l, "x")).toHaveLength(0);
});

test("importInbox reads new lines, holds back a partial line, skips garbage", () => {
  const dir = tmp();
  const inbox = join(dir, "inbox.jsonl");
  const l = new Ledger(join(dir, "l.db"));
  const env = (id: string) => ({ uuid: id, usage: { input_tokens: 1, output_tokens: 2 } });
  const line = (id: string) =>
    `${JSON.stringify({ ts: "2026-11-11T00:00:00Z", source: "spawn:s", envelope: env(id) })}\n`;
  writeFileSync(inbox, `${line("a")}garbled\nnull\n123\n${line("b").slice(0, 20)}`);
  expect(importInbox(l, inbox)).toBe(1);
  writeFileSync(inbox, `${line("a")}garbled\nnull\n123\n${line("b")}`);
  expect(importInbox(l, inbox)).toBe(1);
  expect(importInbox(l, inbox)).toBe(0);
  expect(rows(l, "spawn:s").map((r) => r.dedupe_key)).toEqual(["a", "b"]);
  expect(importInbox(l, join(dir, "nope.jsonl"))).toBe(0);
});

test("importInbox returns 0 for a directory", () => {
  const dir = tmp();
  mkdirSync(join(dir, "d"));
  expect(importInbox(new Ledger(join(dir, "l.db")), join(dir, "d"))).toBe(0);
});

test("importInbox is idempotent after the offset is reset", () => {
  const dir = tmp();
  const inbox = join(dir, "inbox.jsonl");
  const l = new Ledger(join(dir, "l.db"));
  const rec = {
    ts: "2026-11-11T00:00:00Z",
    source: "spawn:s",
    envelope: { usage: { input_tokens: 1, output_tokens: 2 } },
  };
  writeFileSync(inbox, `${JSON.stringify(rec)}\n`);
  expect(importInbox(l, inbox)).toBe(1);
  l.setOffset(inbox, 0, 0);
  importInbox(l, inbox);
  expect(rows(l, "spawn:s")).toHaveLength(1);
});

test("uuid-less envelopes in one session stay distinct", () => {
  const l = new Ledger(join(tmp(), "l.db"));
  const e = (n: number) => ({ session_id: "same", usage: { input_tokens: n, output_tokens: 1 } });
  recordEnvelope(l, e(1), "s", "2026-11-11T00:00:00Z");
  recordEnvelope(l, e(2), "s", "2026-11-11T00:00:01Z");
  expect(rows(l, "s")).toHaveLength(2);
});

test("importClaudeMem re-reads rows sharing the watermark epoch without double counting", () => {
  const dir = tmp();
  const path = join(dir, "cm.db");
  const cm = new Database(path);
  cm.exec(
    "CREATE TABLE observations (id INTEGER PRIMARY KEY, discovery_tokens INTEGER, created_at_epoch INTEGER)",
  );
  cm.run("INSERT INTO observations VALUES (1, 100, 1794378957500)");
  const l = new Ledger(join(dir, "l.db"));
  expect(importClaudeMem(l, path)).toBe(1);
  cm.run("INSERT INTO observations VALUES (2, 50, 1794378957500)");
  importClaudeMem(l, path);
  expect(rows(l, "claude-mem").map((r) => r.dedupe_key)).toEqual(["obs:1", "obs:2"]);
});

test("a bad epoch is skipped and counted; schema drift is counted", () => {
  const dir = tmp();
  const path = join(dir, "cm.db");
  const cm = new Database(path);
  cm.exec(
    "CREATE TABLE observations (id INTEGER PRIMARY KEY, discovery_tokens INTEGER, created_at_epoch INTEGER)",
  );
  cm.run("INSERT INTO observations VALUES (1, 100, 9e18), (2, 5, 1794378957500)");
  const l = new Ledger(join(dir, "l.db"));
  importClaudeMem(l, path);
  expect(rows(l, "claude-mem").map((r) => r.dedupe_key)).toEqual(["obs:2"]);
  const shape = (k: string) =>
    l.db.query("SELECT count FROM unknown_shapes WHERE shape = ?").get(k);
  expect(shape("import:claude-mem:bad-epoch")).toEqual({ count: 1 });
  const bad = join(dir, "x.db");
  new Database(bad).exec("CREATE TABLE other (a)");
  const quiet = () => {};
  expect(importClaudeMem(l, bad, quiet)).toBe(0);
  expect(importModelCalls(l, bad, quiet)).toBe(0);
  expect(shape("import:claude-mem")).toEqual({ count: 1 });
  expect(shape("import:mistake-mining")).toEqual({ count: 1 });
});

test("a bad-epoch row does not stall the watermark", () => {
  const dir = tmp();
  const path = join(dir, "cm.db");
  const cm = new Database(path);
  cm.exec(
    "CREATE TABLE observations (id INTEGER PRIMARY KEY, discovery_tokens INTEGER, created_at_epoch INTEGER)",
  );
  cm.run("INSERT INTO observations VALUES (1, 100, 1794378957500), (2, 5, 9e18)");
  const l = new Ledger(join(dir, "l.db"));
  importClaudeMem(l, path);
  cm.run("INSERT INTO observations VALUES (3, 7, 1794378999000)");
  expect(importClaudeMem(l, path)).toBe(1);
  expect(rows(l, "claude-mem").map((r) => r.dedupe_key)).toEqual(["obs:1", "obs:3"]);
  const c = l.db
    .query("SELECT count FROM unknown_shapes WHERE shape = 'import:claude-mem:bad-epoch'")
    .get();
  expect(c).toEqual({ count: 1 });
});

test("importClaudeMem imports a late row with an older epoch but a higher id", () => {
  const dir = tmp();
  const path = join(dir, "cm.db");
  const cm = new Database(path);
  cm.exec(
    "CREATE TABLE observations (id INTEGER PRIMARY KEY, discovery_tokens INTEGER, created_at_epoch INTEGER)",
  );
  cm.run("INSERT INTO observations VALUES (1, 100, 1794378965687)");
  const l = new Ledger(join(dir, "l.db"));
  expect(importClaudeMem(l, path)).toBe(1);
  cm.run("INSERT INTO observations VALUES (2, 50, 1794378957500)");
  expect(importClaudeMem(l, path)).toBe(1);
  expect(rows(l, "claude-mem").map((r) => r.dedupe_key)).toEqual(["obs:2", "obs:1"]);
});

test("a legacy epoch watermark is not read as an id", () => {
  const dir = tmp();
  const path = join(dir, "cm.db");
  const cm = new Database(path);
  cm.exec(
    "CREATE TABLE observations (id INTEGER PRIMARY KEY, discovery_tokens INTEGER, created_at_epoch INTEGER)",
  );
  cm.run("INSERT INTO observations VALUES (1, 100, 1794378957500)");
  const l = new Ledger(join(dir, "l.db"));
  l.setOffset("claude-mem:watermark", 1794378957500, 0);
  expect(importClaudeMem(l, path)).toBe(1);
});

test("importInbox accepts only spawn: sources and counts the rest", () => {
  const dir = tmp();
  const inbox = join(dir, "inbox.jsonl");
  const l = new Ledger(join(dir, "l.db"));
  const env = { usage: { input_tokens: 1, output_tokens: 2 } };
  const rec = (source: string, uuid: string) =>
    JSON.stringify({ ts: "2026-11-11T00:00:00Z", source, envelope: { ...env, uuid } });
  writeFileSync(
    inbox,
    `${[rec("spawn:x", "a"), rec("mistake-mining:review", "b"), rec("transcript", "c")].join("\n")}\n`,
  );
  expect(importInbox(l, inbox)).toBe(1);
  expect(rows(l, "spawn:x")).toHaveLength(1);
  expect(rows(l, "mistake-mining:review")).toHaveLength(0);
  expect(rows(l, "transcript")).toHaveLength(0);
  expect(
    l.db.query("SELECT count FROM unknown_shapes WHERE shape = 'import:inbox:bad-source'").get(),
  ).toEqual({ count: 2 });
});
