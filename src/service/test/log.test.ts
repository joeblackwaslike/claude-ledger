import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOG_CAP_BYTES, openLog } from "../src/log";

let dir: string;
let original: typeof console.error;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-log-"));
  original = console.error;
  console.error = () => undefined;
});
afterEach(() => {
  console.error = original;
  rmSync(dir, { recursive: true, force: true });
});

describe("openLog", () => {
  test("creates service.log with mode 0600 and writes the message", () => {
    openLog(dir)("claude-ledger: hello");
    const path = join(dir, "service.log");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).toContain("claude-ledger: hello");
  });

  test("still writes to stderr", () => {
    const seen: string[] = [];
    console.error = (m: string) => void seen.push(m);
    openLog(dir)("claude-ledger: to stderr");
    expect(seen).toEqual(["claude-ledger: to stderr"]);
  });

  test("rotates a log over 1 MB to service.log.1, replacing the old one", () => {
    const path = join(dir, "service.log");
    writeFileSync(path, "x".repeat(LOG_CAP_BYTES + 1));
    writeFileSync(`${path}.1`, "old");
    openLog(dir)("claude-ledger: fresh");
    expect(readFileSync(`${path}.1`, "utf8")).toBe("x".repeat(LOG_CAP_BYTES + 1));
    expect(readFileSync(path, "utf8")).toContain("claude-ledger: fresh");
    expect(statSync(path).size).toBeLessThan(200);
  });

  test("rotates once the file passes the cap while running", () => {
    const write = openLog(dir, 200);
    for (let i = 0; i < 30; i++) write("0123456789abcdef");
    const path = join(dir, "service.log");
    expect(existsSync(`${path}.1`)).toBe(true);
    expect(statSync(path).size).toBeLessThan(200 + 60);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("keeps a log at or under 1 MB", () => {
    const path = join(dir, "service.log");
    writeFileSync(path, "x".repeat(LOG_CAP_BYTES));
    openLog(dir)("claude-ledger: more");
    expect(existsSync(`${path}.1`)).toBe(false);
  });

  test("still appends when rotation fails, and does not retry the rename every write", () => {
    const path = join(dir, "service.log");
    mkdirSync(`${path}.1`);
    writeFileSync(`${path}.1/keep`, "x");
    const write = openLog(dir, 100);
    for (let i = 0; i < 10; i++) write("0123456789abcdef");
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(10);
    expect(statSync(`${path}.1`).isDirectory()).toBe(true);
  });

  test("a failed rotation at open does not stop later appends", () => {
    const path = join(dir, "service.log");
    writeFileSync(path, "x".repeat(LOG_CAP_BYTES + 1));
    mkdirSync(`${path}.1`);
    writeFileSync(`${path}.1/keep`, "x");
    openLog(dir)("claude-ledger: after failed rotation");
    expect(readFileSync(path, "utf8")).toContain("claude-ledger: after failed rotation");
  });
});
