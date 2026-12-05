import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock } from "../src/lock";

const lockPath = () => join(mkdtempSync(join(tmpdir(), "ql-lock-")), "sub", "service.lock");

test("second acquire fails while the holder is alive, then succeeds after release", () => {
  const p = lockPath();
  const a = acquireLock(p);
  expect(a.acquired).toBe(true);
  const b = acquireLock(p, 999_999_999, { match: "bun" });
  expect(b).toEqual({ acquired: false, pid: process.pid });
  if (a.acquired) a.release();
  expect(existsSync(p)).toBe(false);
  expect(acquireLock(p).acquired).toBe(true);
});

test("a stale pid is reclaimed", () => {
  const p = lockPath();
  expect(acquireLock(p).acquired).toBe(true);
  writeFileSync(p, "2147483646");
  const c = acquireLock(p);
  expect(c.acquired).toBe(true);
});

test("a live pid whose command does not match is reclaimed", () => {
  const p = lockPath();
  acquireLock(p);
  writeFileSync(p, String(process.pid));
  expect(acquireLock(p, 1, { match: "definitely-not-this-process" }).acquired).toBe(true);
});

test("a live pid whose command matches makes the second start refuse", () => {
  const p = lockPath();
  acquireLock(p);
  writeFileSync(p, String(process.pid));
  expect(acquireLock(p, 1, { match: "bun" })).toEqual({ acquired: false, pid: process.pid });
});

test("an empty lock file is respected when fresh and reclaimed when older than 5 seconds", () => {
  const p = lockPath();
  acquireLock(p);
  writeFileSync(p, "");
  expect(acquireLock(p).acquired).toBe(false);
  const old = new Date(Date.now() - 10_000);
  utimesSync(p, old, old);
  expect(acquireLock(p).acquired).toBe(true);
});

test("a lock held by a live claude-ledger-service process is not stolen", () => {
  const p = lockPath();
  const holder = Bun.spawn(["bun", "-e", "setTimeout(() => {}, 30000)", "claude-ledger-service"]);
  try {
    expect(acquireLock(p, holder.pid).acquired).toBe(true);
    expect(acquireLock(p)).toEqual({ acquired: false, pid: holder.pid });
  } finally {
    holder.kill();
  }
});
