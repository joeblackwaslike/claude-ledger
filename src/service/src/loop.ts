import { type FSWatcher, watch } from "node:fs";
import { join } from "node:path";
import { transcriptFiles, withMtimes } from "./ingest";
import type { Ledger } from "./ledger";

const STEPS = [
  "poll",
  "statusline",
  "inbox",
  "claudeMem",
  "modelCalls",
  "transcripts",
  "budget",
] as const;
export type Step = (typeof STEPS)[number];
export type CycleDeps = Record<
  Step,
  (ledger: Ledger) => Promise<number | undefined> | number | undefined
>;
export type CycleReport = {
  rows: Partial<Record<Step, number>>;
  errors: { step: Step; name: string }[];
};

export async function runCycle(ledger: Ledger, deps: CycleDeps): Promise<CycleReport> {
  const report: CycleReport = { rows: {}, errors: [] };
  for (const step of STEPS) {
    try {
      report.rows[step] = (await deps[step](ledger)) || 0;
    } catch (e) {
      report.errors.push({ step, name: e instanceof Error ? e.name : "unknown" });
    }
  }
  return report;
}

const SWEEP_MS = 30 * 60_000;
const RECENT_MS = 2 * 24 * 3600_000;
const MAX_FAILURES = 3;
export const errName = (e: unknown) =>
  e instanceof Error ? ((e as { code?: string }).code ?? e.name) : "unknown";
export const logUnreadable = (log: (msg: string) => void) => (e: unknown) =>
  log(`claude-ledger: skipped an unreadable folder (${errName(e)})`);

export type PassOpts = {
  ingest: (ledger: Ledger, file: string) => Promise<number>;
  log: (msg: string) => void;
  watchFn?: typeof watch;
  now?: () => number;
};

export function transcriptPass(root: string, opts: PassOpts) {
  const dirty = new Set<string>();
  const failures = new Map<string, number>();
  const watchFn = opts.watchFn ?? watch;
  const clock = opts.now ?? Date.now;
  let lastSweep = clock();
  let watcher: FSWatcher | null = null;
  let warned = false;

  const start = () => {
    try {
      watcher = watchFn(root, { recursive: true }, (_ev, name) => {
        if (typeof name === "string" && name.endsWith(".jsonl")) dirty.add(join(root, name));
      });
      watcher.on("error", (e) => {
        opts.log(`claude-ledger: watcher error (${errName(e)})`);
        watcher?.close();
        watcher = null;
        lastSweep = Number.NEGATIVE_INFINITY;
      });
      warned = false;
    } catch (e) {
      watcher = null;
      if (!warned) opts.log(`claude-ledger: watcher unavailable (${errName(e)})`);
      warned = true;
    }
  };

  const sweep = async (now: number) => {
    lastSweep = now;
    const files = await transcriptFiles(root, { onUnreadable: logUnreadable(opts.log) });
    for (const { f, m } of await withMtimes(files)) {
      if (now - m < RECENT_MS) dirty.add(f);
    }
  };

  return {
    start,
    stop() {
      watcher?.close();
    },
    markDirty(f: string) {
      dirty.add(f);
    },
    async run(ledger: Ledger): Promise<number> {
      const now = clock();
      if (!watcher) start();
      if (now - lastSweep >= SWEEP_MS) {
        try {
          await sweep(now);
        } catch (e) {
          opts.log(`claude-ledger: sweep failed (${errName(e)})`);
        }
      }
      const batch = [...dirty];
      dirty.clear();
      let rows = 0;
      for (const f of batch) {
        try {
          rows += await opts.ingest(ledger, f);
          failures.delete(f);
        } catch (e) {
          if ((e as { code?: string })?.code === "ENOENT") {
            failures.delete(f);
            continue;
          }
          opts.log(`claude-ledger: ingest failed (${errName(e)})`);
          const n = (failures.get(f) ?? 0) + 1;
          if (n >= MAX_FAILURES) failures.delete(f);
          else {
            failures.set(f, n);
            dirty.add(f);
          }
        }
      }
      return rows;
    },
  };
}

export type LoopOpts = {
  ledger: Ledger;
  deps: CycleDeps;
  pass: { run: (ledger: Ledger) => Promise<number> };
  batches: Iterable<string[]> | Promise<Iterable<string[]>>;
  ingestBatch: (files: string[]) => Promise<unknown>;
  scheduler: { setInterval: (fn: () => unknown, ms: number) => unknown };
  batchPauseMs?: number;
  cycleMs: number;
  tickMs: number;
  pollQuota?: () => Promise<unknown>;
  afterTick?: () => Promise<unknown>;
  log: (msg: string) => void;
};

export function startLoop(o: LoopOpts) {
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  let cyclePending = false;
  let tickPending = false;

  const cycle = () => {
    if (cyclePending) return Promise.resolve();
    cyclePending = true;
    return serial(async () => {
      try {
        const r = await runCycle(o.ledger, o.deps);
        if (r.errors.length) o.log(`claude-ledger: cycle errors ${JSON.stringify(r.errors)}`);
      } finally {
        cyclePending = false;
      }
    });
  };
  const tick = () => {
    if (tickPending) return Promise.resolve();
    tickPending = true;
    return serial(async () => {
      try {
        await o.pollQuota?.();
      } catch (e) {
        o.log(`claude-ledger: quota poll failed (${errName(e)})`);
      }
      try {
        await o.pass.run(o.ledger);
      } catch (e) {
        o.log(`claude-ledger: ingest failed (${errName(e)})`);
      }
      try {
        await o.afterTick?.();
      } catch (e) {
        o.log(`claude-ledger: profile pass failed (${errName(e)})`);
      } finally {
        tickPending = false;
      }
    });
  };

  o.scheduler.setInterval(cycle, o.cycleMs);
  o.scheduler.setInterval(tick, o.tickMs);
  void cycle();

  let iter: Iterator<string[]> | undefined;
  const pump = async (): Promise<void> => {
    if (!iter) {
      try {
        iter = (await o.batches)[Symbol.iterator]();
      } catch (e) {
        o.log(`claude-ledger: backfill walk failed (${errName(e)})`);
        return;
      }
    }
    const next = iter.next();
    if (next.done) return;
    await serial(async () => {
      try {
        await o.ingestBatch(next.value);
      } catch (e) {
        o.log(`claude-ledger: backfill batch failed (${errName(e)})`);
      }
    });
    await Bun.sleep(o.batchPauseMs ?? 5);
    return pump();
  };
  const done = pump();
  return { done, idle: () => chain, cycle, tick };
}
