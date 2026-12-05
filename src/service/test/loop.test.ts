import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { statusMain } from "../bin/status";
import { Ledger } from "../src/ledger";
import { type CycleDeps, startLoop, transcriptPass } from "../src/loop";

let dir: string;
let ledger: Ledger;
const none = async () => 0;
const log = () => {};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-loop-"));
  ledger = new Ledger(join(dir, "ledger.db"));
});
afterEach(() => {
  ledger.db.close();
  rmSync(dir, { recursive: true, force: true });
});

function fakeScheduler() {
  const fns: (() => unknown)[] = [];
  return { fns, setInterval: (fn: () => unknown) => void fns.push(fn) };
}

const deps = (events: string[], over: Partial<CycleDeps> = {}): CycleDeps => ({
  poll: async () => void events.push("cycle"),
  statusline: none,
  inbox: none,
  claudeMem: none,
  modelCalls: none,
  transcripts: none,
  budget: () => 0,
  ...over,
});

describe("startLoop", () => {
  test("each tick calls pollQuota, and a throwing pollQuota does not stop ingestion", async () => {
    const events: string[] = [];
    const loop = startLoop({
      ledger,
      deps: deps(events),
      pass: { run: async () => events.push("pass") },
      batches: [],
      ingestBatch: none,
      scheduler: fakeScheduler(),
      cycleMs: 1,
      tickMs: 1,
      pollQuota: async () => {
        events.push("quota");
        throw new TypeError("x");
      },
      log,
    });
    await loop.idle();
    events.length = 0;
    await loop.tick();
    expect(events).toEqual(["quota", "pass"]);
  });

  test("runs afterTick after the transcript pass and logs its failure", async () => {
    const events: string[] = [];
    const logs: string[] = [];
    let fail = false;
    const loop = startLoop({
      ledger,
      deps: deps(events),
      pass: { run: async () => events.push("pass") },
      batches: [],
      ingestBatch: none,
      scheduler: fakeScheduler(),
      cycleMs: 1,
      tickMs: 1,
      afterTick: async () => {
        events.push("after");
        if (fail) throw new TypeError("x");
      },
      log: (m) => logs.push(m),
    });
    await loop.idle();
    events.length = 0;
    await loop.tick();
    expect(events).toEqual(["pass", "after"]);
    fail = true;
    await loop.tick();
    expect(logs).toContain("claude-ledger: profile pass failed (TypeError)");
  });

  test("cycles run while the backfill file list is still being built", async () => {
    const events: string[] = [];
    let resolve!: (b: string[][]) => void;
    const loop = startLoop({
      ledger,
      deps: deps(events),
      pass: { run: none },
      batches: new Promise<string[][]>((r) => {
        resolve = r;
      }),
      ingestBatch: async (files) => void events.push(`batch:${files[0]}`),
      scheduler: fakeScheduler(),
      cycleMs: 1,
      tickMs: 1,
      log,
    });
    await loop.idle();
    expect(events).toEqual(["cycle"]);
    resolve([["a"], ["b"]]);
    await loop.done;
    expect(events).toEqual(["cycle", "batch:a", "batch:b"]);
  });

  test("a failed backfill walk is logged and the loop keeps running", async () => {
    const logged: string[] = [];
    const loop = startLoop({
      ledger,
      deps: deps([]),
      pass: { run: none },
      batches: Promise.reject(Object.assign(new Error("walk"), { code: "EACCES" })),
      ingestBatch: none,
      scheduler: fakeScheduler(),
      cycleMs: 1,
      tickMs: 1,
      log: (m) => logged.push(m),
    });
    await loop.done;
    expect(logged).toContain("claude-ledger: backfill walk failed (EACCES)");
  });

  test("a cycle due mid-backfill runs between batches, not after the backfill", async () => {
    const events: string[] = [];
    const sched = fakeScheduler();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const loop = startLoop({
      ledger,
      deps: deps(events),
      pass: { run: none },
      batches: [["a"], ["b"], ["c"]],
      ingestBatch: async (files) => {
        events.push(`batch:${files[0]}`);
        if (files[0] === "a") await gate;
      },
      scheduler: sched,
      cycleMs: 1,
      tickMs: 1,
      log,
    });
    await Bun.sleep(5);
    sched.fns[0]?.();
    release();
    await loop.done;
    expect(events).toEqual(["cycle", "batch:a", "cycle", "batch:b", "batch:c"]);
  });

  test("pauses batchPauseMs between backfill batches", async () => {
    const times: number[] = [];
    const loop = startLoop({
      ledger,
      deps: deps([]),
      pass: { run: none },
      batches: [["a"], ["b"], ["c"]],
      ingestBatch: async () => void times.push(performance.now()),
      scheduler: fakeScheduler(),
      batchPauseMs: 40,
      cycleMs: 1,
      tickMs: 1,
      log,
    });
    await loop.done;
    expect(times).toHaveLength(3);
    expect((times[2] as number) - (times[0] as number)).toBeGreaterThanOrEqual(70);
  });

  test("skips a cycle tick while one is in flight", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const sched = fakeScheduler();
    const loop = startLoop({
      ledger,
      deps: deps([], {
        poll: async () => {
          calls++;
          await gate;
          return 0;
        },
      }),
      pass: { run: none },
      batches: [],
      ingestBatch: none,
      scheduler: sched,
      cycleMs: 1,
      tickMs: 1,
      log,
    });
    sched.fns[0]?.();
    sched.fns[0]?.();
    release();
    await loop.done;
    await loop.idle();
    expect(calls).toBe(1);
  });
});

describe("transcriptPass", () => {
  test("missing root does not throw and run still works", async () => {
    const pass = transcriptPass(join(dir, "nope"), { ingest: none, log });
    expect(() => pass.start()).not.toThrow();
    expect(await pass.run(ledger)).toBe(0);
  });

  test("a watcher error event does not crash", () => {
    const w = new EventEmitter() as EventEmitter & { close(): void };
    w.close = () => {};
    const pass = transcriptPass(dir, { ingest: none, log, watchFn: () => w as never });
    pass.start();
    expect(() => w.emit("error", new Error("boom"))).not.toThrow();
  });

  test("a deleted file does not block files after it nor loop", async () => {
    const good1 = join(dir, "g1.jsonl");
    const good2 = join(dir, "g2.jsonl");
    copyFileSync(join(import.meta.dir, "fixtures/session.jsonl"), good1);
    copyFileSync(join(import.meta.dir, "fixtures/subagent.jsonl"), good2);
    const gone = join(dir, "gone.jsonl");
    const seen: string[] = [];
    const { ingestFile } = await import("../src/ingest");
    const pass = transcriptPass(dir, {
      ingest: async (l, f) => {
        seen.push(f);
        return (await ingestFile(l, f, {})).rows;
      },
      log,
      watchFn: (() => new EventEmitter()) as never,
    });
    for (const f of [good1, gone, good2]) pass.markDirty(f);
    const rows = await pass.run(ledger);
    expect(rows).toBeGreaterThan(0);
    expect(seen).toEqual([good1, gone, good2]);
    await pass.run(ledger);
    expect(seen.filter((f) => f === gone).length).toBe(1);
  });

  test("a persistently failing file is dropped after 3 failures", async () => {
    let n = 0;
    const pass = transcriptPass(dir, {
      ingest: async () => {
        n++;
        throw new TypeError("x");
      },
      log,
    });
    pass.markDirty("/x.jsonl");
    for (let i = 0; i < 6; i++) await pass.run(ledger);
    expect(n).toBe(3);
  });
});

test("statusMain with no ledger returns one line and exit code 1", () => {
  const r = statusMain(join(dir, "missing.db"), Date.now());
  expect(r.code).toBe(1);
  expect(r.text).toBe(`no ledger at ${join(dir, "missing.db")}`);
});
