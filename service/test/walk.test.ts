import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transcriptFiles } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { transcriptPass } from "../src/loop";

let root: string;
const put = (rel: string) => {
  const f = join(root, rel);
  mkdirSync(join(f, ".."), { recursive: true });
  writeFileSync(f, "");
  return f;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "walk-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("transcriptFiles finds main, subagent and workflow transcripts", async () => {
  const want = [
    put("-proj/s1.jsonl"),
    put("-proj/s1/subagents/agent-a.jsonl"),
    put("-proj/s1/subagents/workflows/wf_1/agent-b.jsonl"),
    put("-proj/s2.jsonl"),
    put("-other/s3/subagents/agent-c.jsonl"),
  ];
  put("-proj/s1/tool-results/out.jsonl");
  put("-proj/s1/tool-results/out.txt");
  put("-proj/memory/notes.md");
  put("-manifest.json");
  expect((await transcriptFiles(root)).sort()).toEqual(want.sort());
});

test("transcriptFiles on a missing root is empty", async () => {
  expect(await transcriptFiles(join(root, "nope"))).toEqual([]);
});

test("transcriptFiles lets other work run while it walks", async () => {
  for (let i = 0; i < 5; i++) put(`-proj/s${i}/subagents/a.jsonl`);
  let ranDuringWalk = false;
  let done = false;
  setImmediate(() => {
    ranDuringWalk = !done;
  });
  await transcriptFiles(root, 1);
  done = true;
  expect(ranDuringWalk).toBe(true);
});

test("the first transcript pass leaves discovery to the backfill, later sweeps find recent files", async () => {
  const f = put("-proj/s1.jsonl");
  const ledger = new Ledger(":memory:");
  const seen: string[] = [];
  let clock = 1_000_000;
  const pass = transcriptPass(root, {
    ingest: async (_l, file) => {
      seen.push(file);
      return 0;
    },
    log: () => {},
    watchFn: (() => ({ on() {}, close() {} })) as never,
    now: () => clock,
  });
  await pass.run(ledger);
  expect(seen).toEqual([]);
  clock += 30 * 60_000;
  await pass.run(ledger);
  expect(seen).toEqual([f]);
});
