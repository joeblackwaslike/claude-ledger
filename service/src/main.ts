import { type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { homedir, setPriority } from "node:os";
import { join } from "node:path";
import { backfill, ingestFile } from "./ingest";
import { Ledger } from "./ledger";
import { importStatuslineInbox, pollOnce } from "./meter";
import { ghPrLookup } from "./pr";
import { importClaudeMem, importInbox, importModelCalls } from "./side-ledgers";

export type Config = {
  ledgerPath: string;
  statuslinePath: string;
  inboxPath: string;
  claudeMemDb: string;
  modelCallsDb: string;
  transcriptsRoot: string;
};

export function defaultConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const home = homedir();
  const ql = join(home, ".claude", "quota-ledger");
  return {
    ledgerPath: join(ql, "ledger.db"),
    statuslinePath: join(ql, "statusline.jsonl"),
    inboxPath: env.QL_INBOX || join(ql, "inbox.jsonl"),
    claudeMemDb: join(home, ".claude-mem", "claude-mem.db"),
    modelCallsDb: join(env.MISTAKE_MINING_HOME || join(home, ".mistake-mining"), "metrics.db"),
    transcriptsRoot: join(home, ".claude", "projects"),
  };
}

const STEPS = ["poll", "statusline", "inbox", "claudeMem", "modelCalls", "transcripts"] as const;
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

const TICK_MS = 30_000;
const CYCLE_MS = 5 * 60_000;
const RECENT_MS = 2 * 24 * 3600_000;

export function transcriptPass(root: string, prLookup = ghPrLookup()) {
  const dirty = new Set<string>();
  let lastSweep = 0;
  let watcher: FSWatcher | null = null;

  const sweep = (now: number) => {
    lastSweep = now;
    for (const rel of readdirSync(root, { recursive: true }) as string[]) {
      if (!rel.endsWith(".jsonl")) continue;
      const f = join(root, rel);
      try {
        if (now - statSync(f).mtimeMs < RECENT_MS) dirty.add(f);
      } catch {}
    }
  };

  return {
    start() {
      watcher = watch(root, { recursive: true }, (_ev, name) => {
        if (name?.endsWith(".jsonl")) dirty.add(join(root, name));
      });
    },
    stop() {
      watcher?.close();
    },
    async run(ledger: Ledger): Promise<number> {
      const now = Date.now();
      if (now - lastSweep >= CYCLE_MS) sweep(now);
      const batch = [...dirty];
      dirty.clear();
      let rows = 0;
      for (const [i, f] of batch.entries()) {
        try {
          rows += (await ingestFile(ledger, f, { prLookup })).rows;
        } catch (e) {
          for (const rest of batch.slice(i)) dirty.add(rest);
          throw e;
        }
      }
      return rows;
    },
  };
}

export function defaultDeps(
  config: Config,
  transcripts: (l: Ledger) => Promise<number>,
): CycleDeps {
  return {
    poll: (l) => pollOnce(l).then(() => undefined),
    statusline: (l) => importStatuslineInbox(l, config.statuslinePath),
    inbox: (l) => importInbox(l, config.inboxPath),
    claudeMem: (l) => importClaudeMem(l, config.claudeMemDb),
    modelCalls: (l) => importModelCalls(l, config.modelCallsDb),
    transcripts,
  };
}

export async function main(config: Config = defaultConfig()): Promise<void> {
  setPriority(process.pid, 10);
  const ledger = new Ledger(config.ledgerPath);
  const pass = transcriptPass(config.transcriptsRoot);
  const deps = defaultDeps(config, (l) => pass.run(l));
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  const cycle = () =>
    serial(async () => {
      const r = await runCycle(ledger, deps);
      if (r.errors.length) console.error("quota-ledger: cycle errors", JSON.stringify(r.errors));
    });
  const tick = () =>
    serial(async () => {
      try {
        await pass.run(ledger);
      } catch (e) {
        console.error(`quota-ledger: ingest failed (${e instanceof Error ? e.name : "unknown"})`);
      }
    });

  const shutdown = () => {
    pass.stop();
    ledger.db.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  pass.start();
  try {
    await backfill(ledger, config.transcriptsRoot, { prLookup: ghPrLookup() });
  } catch (e) {
    console.error(`quota-ledger: backfill failed (${e instanceof Error ? e.name : "unknown"})`);
  }
  await cycle();
  setInterval(cycle, CYCLE_MS);
  setInterval(tick, TICK_MS);
}

if (import.meta.main) await main();
