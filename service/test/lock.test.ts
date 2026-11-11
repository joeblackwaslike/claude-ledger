import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock } from "../src/lock";

const lockPath = () => join(mkdtempSync(join(tmpdir(), "ql-lock-")), "sub", "service.lock");

test("second acquire fails while the holder is alive, then succeeds after release", () => {
  const p = lockPath();
  const a = acquireLock(p);
  expect(a.acquired).toBe(true);
  const b = acquireLock(p, 999_999_999);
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

test("an unreadable pid file is treated as stale", () => {
  const p = lockPath();
  acquireLock(p);
  writeFileSync(p, "");
  expect(acquireLock(p).acquired).toBe(true);
});
