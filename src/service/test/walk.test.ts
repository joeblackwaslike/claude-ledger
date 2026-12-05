import { afterEach, beforeEach, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newestFirst, transcriptFiles } from "../src/ingest";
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
afterEach(() => {
  chmodSync(root, 0o700);
  rmSync(root, { recursive: true, force: true });
});

test("transcriptFiles finds main, subagent and workflow transcripts", async () => {
  const want = [
    put("loose.jsonl"),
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
  await transcriptFiles(root, { yieldEvery: 1 });
  done = true;
  expect(ranDuringWalk).toBe(true);
});

const asRoot = process.getuid?.() === 0;

test.skipIf(asRoot)("transcriptFiles reports an unreadable folder and keeps walking", async () => {
  put("-proj/s1/subagents/a.jsonl");
  const other = put("-proj/s2.jsonl");
  chmodSync(join(root, "-proj", "s1"), 0);
  const codes: string[] = [];
  try {
    const files = await transcriptFiles(root, {
      onUnreadable: (e) => codes.push((e as { code?: string }).code ?? ""),
    });
    expect(files).toEqual([other]);
    expect(codes).toEqual(["EACCES"]);
  } finally {
    chmodSync(join(root, "-proj", "s1"), 0o700);
  }
});

test.skipIf(asRoot)("transcriptFiles fails when the root itself cannot be read", async () => {
  put("-proj/s1.jsonl");
  chmodSync(root, 0);
  await expect(transcriptFiles(root)).rejects.toMatchObject({ code: "EACCES" });
});

test("newestFirst orders by mtime, skips vanished files and lets other work run", async () => {
  const stat = (f: string) => {
    if (f === "b") throw Object.assign(new Error("x"), { code: "ENOENT" });
    return { mtimeMs: f === "a" ? 1 : 2 };
  };
  let ranDuring = false;
  let done = false;
  setImmediate(() => {
    ranDuring = !done;
  });
  const out = await newestFirst(["a", "b", "c"], stat, 1);
  done = true;
  expect(out).toEqual(["c", "a"]);
  expect(ranDuring).toBe(true);
});

const MIN = 60_000;
const passFor = (clock: () => number, seen: string[], watchFn?: unknown) =>
  transcriptPass(root, {
    ingest: async (_l, file) => {
      seen.push(file);
      return 0;
    },
    log: () => {},
    watchFn: (watchFn ?? (() => ({ on() {}, close() {} }))) as never,
    now: clock,
  });

test("the sweep skips startup, runs every 30 minutes and only picks files changed in the last 2 days", async () => {
  const fresh = put("-proj/s1.jsonl");
  const stale = put("-proj/s2.jsonl");
  const threeDaysAgo = (Date.now() - 3 * 24 * 60 * MIN) / 1000;
  utimesSync(stale, threeDaysAgo, threeDaysAgo);
  const ledger = new Ledger(":memory:");
  const seen: string[] = [];
  const start = Date.now();
  let clock = start;
  const pass = passFor(() => clock, seen);
  await pass.run(ledger);
  clock = start + 29 * MIN;
  await pass.run(ledger);
  expect(seen).toEqual([]);
  clock = start + 30 * MIN;
  await pass.run(ledger);
  expect(seen).toEqual([fresh]);
});

test("a failed watcher is restarted on the next run, not the next sweep", async () => {
  const ledger = new Ledger(":memory:");
  const watchers: EventEmitter[] = [];
  const watchFn = () => {
    const w = Object.assign(new EventEmitter(), { close() {} });
    watchers.push(w);
    return w;
  };
  const pass = passFor(() => Date.now(), [], watchFn);
  pass.start();
  watchers[0]?.emit("error", new Error("gone"));
  await pass.run(ledger);
  expect(watchers.length).toBe(2);
});

test("a watcher error makes the next run sweep to catch up on missed changes", async () => {
  const f = put("-proj/s1.jsonl");
  const ledger = new Ledger(":memory:");
  const watchers: EventEmitter[] = [];
  const watchFn = () => {
    const w = Object.assign(new EventEmitter(), { close() {} });
    watchers.push(w);
    return w;
  };
  const seen: string[] = [];
  const pass = passFor(() => Date.now(), seen, watchFn);
  pass.start();
  watchers[0]?.emit("error", new Error("gone"));
  await pass.run(ledger);
  expect(seen).toEqual([f]);
});

test.skipIf(asRoot)("a failed sweep is logged and watcher-reported files still drain", async () => {
  const ledger = new Ledger(":memory:");
  const seen: string[] = [];
  const logged: string[] = [];
  let clock = Date.now();
  const pass = transcriptPass(root, {
    ingest: async (_l, file) => {
      seen.push(file);
      return 0;
    },
    log: (m) => logged.push(m),
    watchFn: (() => ({ on() {}, close() {} })) as never,
    now: () => clock,
  });
  pass.markDirty("/reported.jsonl");
  chmodSync(root, 0);
  clock += 30 * MIN;
  await pass.run(ledger);
  expect(seen).toEqual(["/reported.jsonl"]);
  expect(logged).toContain("claude-ledger: sweep failed (EACCES)");
});
