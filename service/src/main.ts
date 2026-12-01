import { homedir, setPriority } from "node:os";
import { join } from "node:path";
import { activeAlerts, evaluateConditions, reconcileAlerts } from "./alerts";
import { startServer } from "./api";
import { runFit } from "./fit";
import { backfillBatches, ingestFile } from "./ingest";
import { Ledger } from "./ledger";
import { acquireLock } from "./lock";
import { type CycleDeps, startLoop, transcriptPass } from "./loop";
import { importStatuslineInbox } from "./meter";
import { macNotifier, type Notifier } from "./notify";
import { QuotaPoller } from "./poller";
import { importClaudeMem, importInbox, importModelCalls } from "./side-ledgers";

export { type CycleDeps, type CycleReport, runCycle } from "./loop";

export type Config = {
  ledgerPath: string;
  statuslinePath: string;
  inboxPath: string;
  claudeMemDb: string;
  modelCallsDb: string;
  transcriptsRoot: string;
  lockPath: string;
  batchPauseMs: number;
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
    lockPath: env.QL_LOCK || join(ql, "service.lock"),
    batchPauseMs: 5,
  };
}

const TICK_MS = 30_000;
const CYCLE_MS = 5 * 60_000;

export function defaultDeps(
  config: Config,
  transcripts: (l: Ledger) => Promise<number>,
  notifier: Notifier = macNotifier(),
  sharedPoller?: QuotaPoller,
): CycleDeps {
  let poller = sharedPoller;
  return {
    poll: async (l) => {
      poller ??= new QuotaPoller({ ledger: l, log: (m) => console.error(`quota-ledger: ${m}`) });
      await poller.pollIfDue();
      return undefined;
    },
    statusline: (l) => importStatuslineInbox(l, config.statuslinePath),
    inbox: (l) => importInbox(l, config.inboxPath),
    claudeMem: (l) => importClaudeMem(l, config.claudeMemDb),
    modelCalls: (l) => importModelCalls(l, config.modelCallsDb),
    transcripts,
    budget: (l) => {
      const now = new Date();
      try {
        runFit(l, now);
      } catch (e) {
        console.error(`quota-ledger: fit failed (${e instanceof Error ? e.name : "unknown"})`);
      }
      reconcileAlerts(l, evaluateConditions(l, now), now, notifier);
      return activeAlerts(l).length;
    },
  };
}

export async function main(config: Config = defaultConfig()): Promise<void> {
  const lock = acquireLock(config.lockPath);
  if (!lock.acquired) {
    console.error(`quota-ledger: already running (pid ${lock.pid})`);
    process.exit(0);
  }
  setPriority(process.pid, 10);
  const ledger = new Ledger(config.ledgerPath);
  const log = (m: string) => console.error(m);
  const pass = transcriptPass(config.transcriptsRoot, {
    ingest: async (l, f) => (await ingestFile(l, f, {})).rows,
    log,
  });
  let server: ReturnType<typeof startServer> = null;
  const shutdown = () => {
    server?.stop();
    pass.stop();
    lock.release();
    ledger.db.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  pass.start();
  let batches: string[][] = [];
  try {
    batches = backfillBatches(config.transcriptsRoot);
  } catch (e) {
    log(`quota-ledger: backfill walk failed (${e instanceof Error ? e.name : "unknown"})`);
  }
  const poller = new QuotaPoller({ ledger, log: (m) => log(`quota-ledger: ${m}`) });
  startLoop({
    ledger,
    deps: defaultDeps(config, (l) => pass.run(l), macNotifier(), poller),
    pollQuota: () => poller.pollIfDue(),
    pass,
    batches,
    ingestBatch: async (files) => {
      for (const f of files) {
        try {
          await ingestFile(ledger, f, {});
        } catch (e) {
          if ((e as { code?: string })?.code !== "ENOENT")
            log(`quota-ledger: ingest failed (${e instanceof Error ? e.name : "unknown"})`);
        }
      }
    },
    scheduler: { setInterval },
    batchPauseMs: config.batchPauseMs,
    cycleMs: CYCLE_MS,
    tickMs: TICK_MS,
    log,
  });
  server = startServer(ledger, { port: Number(process.env.QL_PORT ?? 47470), log });
}

if (import.meta.main) await main();
