import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import { importLegacyLedger } from "../src/legacy-import";

let dir: string;
let writer: Database | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "legacy-import-"));
});

afterEach(() => {
  writer?.close();
  writer = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function sha(path: string): string | null {
  return existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null;
}

function seed(path: string, rows: number, offsets = 3): Database {
  const l = new Ledger(path);
  l.db.exec("PRAGMA journal_mode=WAL");
  l.db.exec("PRAGMA wal_autocheckpoint=0");
  l.db.exec("CREATE TABLE IF NOT EXISTS seed_rows (n INTEGER)");
  l.db.transaction(() => {
    for (let i = 0; i < rows; i++) l.db.run("INSERT INTO seed_rows VALUES (?)", [i]);
    for (let i = 0; i < offsets; i++) l.setOffset(`/t/${i}.jsonl`, 100 + i, 1000 + i);
  })();
  return l.db;
}

test("copies every committed row while a writer holds the source open in WAL mode", () => {
  const src = join(dir, "src.db");
  writer = seed(src, 1000);
  const dest = join(dir, "data", "ledger.db");
  mkdirSync(join(dir, "data"));
  const r = importLegacyLedger(src, dest);
  expect(r.reason).toBe("copied");
  expect(r.copied).toBe(true);
  const d = new Database(dest, { readonly: true });
  expect((d.query("SELECT count(*) AS c FROM seed_rows").get() as { c: number }).c).toBe(1000);
  d.close();
});

test("leaves the source byte-identical", () => {
  const src = join(dir, "src.db");
  writer = seed(src, 200);
  mkdirSync(join(dir, "data"));
  const before = [sha(src), sha(`${src}-wal`)];
  importLegacyLedger(src, join(dir, "data", "ledger.db"));
  expect([sha(src), sha(`${src}-wal`)]).toEqual(before);
});

test("does nothing when dest exists", () => {
  const src = join(dir, "src.db");
  writer = seed(src, 5);
  const dest = join(dir, "ledger.db");
  new Database(dest, { create: true }).close();
  const before = sha(dest);
  expect(importLegacyLedger(src, dest)).toEqual({ copied: false, reason: "dest-exists" });
  expect(sha(dest)).toBe(before);
});

test("reports no-source when the source is missing", () => {
  expect(importLegacyLedger(join(dir, "nope.db"), join(dir, "ledger.db"))).toEqual({
    copied: false,
    reason: "no-source",
  });
  expect(existsSync(join(dir, "ledger.db"))).toBe(false);
});

test("a failed copy leaves no partial dest", () => {
  const src = join(dir, "src.db");
  writer = seed(src, 50);
  mkdirSync(join(dir, "ro"));
  chmodSync(join(dir, "ro"), 0o500);
  const dest = join(dir, "ro", "ledger.db");
  const r = importLegacyLedger(src, dest);
  chmodSync(join(dir, "ro"), 0o700);
  expect(r.reason).toBe("failed");
  expect(r.copied).toBe(false);
  expect(readdirSync(join(dir, "ro"))).toEqual([]);
});

test("the import keeps ingest offsets", () => {
  const src = join(dir, "src.db");
  writer = seed(src, 10, 7);
  mkdirSync(join(dir, "data"));
  const r = importLegacyLedger(src, join(dir, "data", "ledger.db"));
  expect(r.rows).toBe(7);
  const l = new Ledger(join(dir, "data", "ledger.db"));
  expect((l.db.query("SELECT count(*) AS c FROM ingest_state").get() as { c: number }).c).toBe(7);
  expect(l.getOffset("/t/3.jsonl")).toEqual({ offset: 103, mtime: 1003 });
  l.db.close();
});

test("a failed import reports the error and leaves a marker", () => {
  const src = join(dir, "src.db");
  writeFileSync(src, "not a database, just text");
  mkdirSync(join(dir, "data"));
  const r = importLegacyLedger(src, join(dir, "data", "ledger.db"));
  expect(r.reason).toBe("failed");
  expect(r.error).toMatch(/\w+Error|\w+: /);
  expect(r.error).not.toContain("just text");
  expect(existsSync(join(dir, "data", "import-pending"))).toBe(true);
  expect(existsSync(join(dir, "data", "ledger.db"))).toBe(false);
});

test("the next start replaces a fresh ledger with the imported copy and clears the marker", () => {
  const src = join(dir, "src.db");
  writer = seed(src, 40, 4);
  const data = join(dir, "data");
  mkdirSync(data);
  writeFileSync(join(data, "import-pending"), "");
  const fresh = new Ledger(join(data, "ledger.db"));
  fresh.db.close();
  const r = importLegacyLedger(src, join(data, "ledger.db"));
  expect(r.reason).toBe("copied");
  expect(existsSync(join(data, "import-pending"))).toBe(false);
  const l = new Ledger(join(data, "ledger.db"));
  expect((l.db.query("SELECT count(*) AS c FROM seed_rows").get() as { c: number }).c).toBe(40);
  l.db.close();
});

test("a marker with no source keeps waiting", () => {
  const data = join(dir, "data");
  mkdirSync(data);
  writeFileSync(join(data, "import-pending"), "");
  expect(importLegacyLedger(join(dir, "gone.db"), join(data, "ledger.db")).reason).toBe(
    "no-source",
  );
  expect(existsSync(join(data, "import-pending"))).toBe(true);
});

test("a stale temp file with the same pid does not cause failure", () => {
  const src = join(dir, "src.db");
  writer = seed(src, 10);
  const data = join(dir, "data");
  mkdirSync(data);
  writeFileSync(join(data, `.import-${process.pid}.tmp`), "stale");
  writeFileSync(join(data, ".import-99999.tmp"), "stale");
  expect(importLegacyLedger(src, join(data, "ledger.db")).reason).toBe("copied");
  expect(readdirSync(data).filter((n) => n.endsWith(".tmp"))).toEqual([]);
});
