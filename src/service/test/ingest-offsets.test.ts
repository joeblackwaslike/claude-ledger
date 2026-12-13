import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";

const assistant = (id: string, out: number, text = "") =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-11-08T08:45:01.000Z",
    cwd: "/tmp/nowhere",
    requestId: `req_${id}`,
    message: {
      id: `msg_${id}`,
      model: "claude-sonnet-5-5",
      usage: { input_tokens: 1, output_tokens: out },
      content: text ? [{ type: "text", text }] : [],
    },
  });

const bytes = (s: string) => Buffer.byteLength(s, "utf8") + 1;
const len = (lines: string[], i: number) => bytes(lines[i] ?? "");

let dir: string;
let ledger: Ledger;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-offsets-"));
  ledger = new Ledger(join(dir, "l.db"));
  file = join(dir, "sess-1.jsonl");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const stored = () =>
  ledger.db
    .query("SELECT dedupe_key, file, line_offset FROM usage ORDER BY line_offset")
    .all() as Array<{
    dedupe_key: string;
    file: string | null;
    line_offset: number | null;
  }>;

describe("usage line offsets", () => {
  test("records the byte offset of each assistant line", async () => {
    const lines = [assistant("a", 10), assistant("b", 20), assistant("c", 30)];
    writeFileSync(file, `${lines.join("\n")}\n`);
    await ingestFile(ledger, file, {});
    expect(stored().map((r) => r.line_offset)).toEqual([
      0,
      len(lines, 0),
      len(lines, 0) + len(lines, 1),
    ]);
    expect(stored().every((r) => r.file === file)).toBe(true);
  });

  test("offset follows the line that wins the upsert", async () => {
    const lines = [assistant("a", 10), assistant("a", 50)];
    writeFileSync(file, `${lines.join("\n")}\n`);
    await ingestFile(ledger, file, {});
    expect(stored().map((r) => r.line_offset)).toEqual([len(lines, 0)]);
  });

  test("a later line with lower output leaves the offset alone", async () => {
    const lines = [assistant("a", 50), assistant("a", 10)];
    writeFileSync(file, `${lines.join("\n")}\n`);
    await ingestFile(ledger, file, {});
    expect(stored().map((r) => r.line_offset)).toEqual([0]);
  });

  test("offsets stay right across chunk boundaries", async () => {
    const first = [assistant("a", 10), assistant("b", 20)];
    writeFileSync(file, `${first.join("\n")}\n`);
    await ingestFile(ledger, file, {});
    const second = [assistant("c", 30), assistant("d", 40)];
    appendFileSync(file, `${second.join("\n")}\n`);
    await ingestFile(ledger, file, {});
    const base = len(first, 0) + len(first, 1);
    expect(stored().map((r) => r.line_offset)).toEqual([
      0,
      len(first, 0),
      base,
      base + len(second, 0),
    ]);
  });

  test("offsets stay right when one ingest spans several chunks", async () => {
    const lines = [assistant("a", 10), assistant("b", 20), assistant("c", 30)];
    writeFileSync(file, `${lines.join("\n")}\n`);
    await ingestFile(ledger, file, { chunkBytes: len(lines, 0) + 1 });
    expect(stored().map((r) => r.line_offset)).toEqual([
      0,
      len(lines, 0),
      len(lines, 0) + len(lines, 1),
    ]);
  });

  test("multi-byte text counts bytes, not characters", async () => {
    const lines = [assistant("a", 10, "é—🙂"), assistant("b", 20)];
    writeFileSync(file, `${lines.join("\n")}\n`);
    await ingestFile(ledger, file, {});
    expect(stored().map((r) => r.line_offset)).toEqual([0, len(lines, 0)]);
    expect(len(lines, 0)).toBeGreaterThan((lines[0] ?? "").length + 1);
  });
});
