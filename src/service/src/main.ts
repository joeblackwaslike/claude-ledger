import { chmodSync, mkdirSync } from "node:fs";
import { homedir, setPriority } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import { activeAlerts, evaluateConditions, reconcileAlerts } from "./alerts";
import { apiHandler } from "./api";
import { runFit } from "./fit";
import { backfillBatches, ingestFile } from "./ingest";
import { Ledger } from "./ledger";
import { importLegacyLedger } from "./legacy-import";
import { acquireLock } from "./lock";
import { openLog } from "./log";
import { type CycleDeps, logUnreadable, startLoop, transcriptPass } from "./loop";
import { importStatuslineInbox } from "./meter";
import { queueNotification } from "./outbox";
import { QuotaPoller } from "./poller";
import { importClaudeMem, importInbox, importModelCalls } from "./side-ledgers";
import { startSocketServer } from "./socket";
import { BreakdownJobs } from "./startup/breakdown";
import { countTokensClient } from "./startup/count-tokens";
import { profilePass } from "./startup/profile";
import { MANAGED_SETTINGS_PATH } from "./startup/tips-route";
import { backfillOffsets } from "./timeline/backfill";

export { type CycleDeps, type CycleReport, runCycle } from "./loop";

export type Config = {
  dataDir: string;
  socketDir: string;
  legacyLedgerPath: string;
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
  const dataDir =
    env.CLAUDE_LEDGER_DIR || join(home, "Library", "Application Support", "Claude Ledger");
  return {
    dataDir,
    socketDir: dataDir,
    legacyLedgerPath: join(ql, "ledger.db"),
    ledgerPath: join(dataDir, "ledger.db"),
    statuslinePath: join(ql, "statusline.jsonl"),
    inboxPath: env.QL_INBOX || join(ql, "inbox.jsonl"),
    claudeMemDb: join(home, ".claude-mem", "claude-mem.db"),
    modelCallsDb: join(env.MISTAKE_MINING_HOME || join(home, ".mistake-mining"), "metrics.db"),
    transcriptsRoot: join(home, ".claude", "projects"),
    lockPath: join(dataDir, "service.lock"),
    batchPauseMs: 5,
  };
}

const TICK_MS = 30_000;
const CYCLE_MS = 5 * 60_000;

export function defaultDeps(
  config: Config,
  transcripts: (l: Ledger) => Promise<number>,
  poller: QuotaPoller,
  log: (message: string) => void = console.error,
): CycleDeps {
  return {
    poll: async () => {
      await poller.pollIfDue();
      return undefined;
    },
    statusline: (l) => importStatuslineInbox(l, config.statuslinePath),
    inbox: (l) => importInbox(l, config.inboxPath),
    claudeMem: (l) => importClaudeMem(l, config.claudeMemDb, log),
    modelCalls: (l) => importModelCalls(l, config.modelCallsDb, log),
    transcripts,
    budget: (l) => {
      const now = new Date();
      try {
        runFit(l, now);
      } catch (e) {
        log(`claude-ledger: fit failed (${e instanceof Error ? e.name : "unknown"})`);
      }
      reconcileAlerts(
        l,
        evaluateConditions(l, now),
        now,
        (title, body, kind) => queueNotification(l, kind, title, body, now),
        log,
      );
      return activeAlerts(l).length;
    },
  };
}

const RESTART_EXIT_CODE = 75;

/** Wires shutdown to signals: SIGHUP restarts under launchd (non-zero exit), SIGTERM and SIGINT stop. */
export function installShutdownHandlers(
  on: (signal: NodeJS.Signals, handler: () => void) => void,
  shutdown: (exitCode: number) => void,
): void {
  on("SIGTERM", () => shutdown(0));
  on("SIGINT", () => shutdown(0));
  on("SIGHUP", () => shutdown(RESTART_EXIT_CODE));
}

export async function main(config: Config = defaultConfig()): Promise<0 | undefined> {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  chmodSync(config.dataDir, 0o700);
  const log = openLog(config.dataDir);
  try {
    return await run(config, log);
  } catch (e) {
    log(`claude-ledger: fatal (${e instanceof Error ? e.name : "unknown"})`);
    throw e;
  }
}

async function run(config: Config, log: (message: string) => void): Promise<0 | undefined> {
  const lock = acquireLock(config.lockPath);
  if (!lock.acquired) {
    log(`claude-ledger: already running (pid ${lock.pid})`);
    return 0;
  }
  setPriority(process.pid, 10);
  const imported = importLegacyLedger(config.legacyLedgerPath, config.ledgerPath);
  log(
    `claude-ledger: legacy import ${imported.reason}${imported.error ? ` (${imported.error})` : ""}`,
  );
  const ledger = new Ledger(config.ledgerPath);
  const pass = transcriptPass(config.transcriptsRoot, {
    ingest: async (l, f) => (await ingestFile(l, f, {})).rows,
    log,
  });
  const poller = new QuotaPoller({ ledger, log: (m) => log(`claude-ledger: ${m}`) });
  const breakdowns = new BreakdownJobs({
    ledger,
    count: () => countTokensClient(),
    home: homedir(),
    log,
  });
  const server = await startSocketServer(
    config.socketDir,
    apiHandler({
      ledger,
      poller,
      breakdowns,
      home: homedir(),
      configDir: join(homedir(), ".claude"),
      managedPath: MANAGED_SETTINGS_PATH,
      version: pkg.version,
    }),
  );
  const shutdown = (exitCode: number) => {
    server.stop();
    pass.stop();
    lock.release();
    ledger.db.close();
    process.exit(exitCode);
  };
  installShutdownHandlers((signal, handler) => process.on(signal, handler), shutdown);

  pass.start();
  backfillOffsets(ledger, { root: config.transcriptsRoot, log }).catch((e) =>
    log(
      `claude-ledger: offset backfill failed (${(e as { code?: string })?.code ?? (e instanceof Error ? e.message : "unknown")})`,
    ),
  );
  startLoop({
    ledger,
    deps: defaultDeps(config, (l) => pass.run(l), poller, log),
    pollQuota: () => poller.pollIfDue(),
    afterTick: () => profilePass(ledger, { home: homedir(), log }),
    pass,
    batches: backfillBatches(config.transcriptsRoot, logUnreadable(log)),
    ingestBatch: async (files) => {
      for (const f of files) {
        try {
          await ingestFile(ledger, f, {});
        } catch (e) {
          if ((e as { code?: string })?.code !== "ENOENT")
            log(`claude-ledger: ingest failed (${e instanceof Error ? e.name : "unknown"})`);
        }
      }
    },
    scheduler: { setInterval },
    batchPauseMs: config.batchPauseMs,
    cycleMs: CYCLE_MS,
    tickMs: TICK_MS,
    log,
  });
}

if (import.meta.main) {
  const code = await main();
  if (code !== undefined) process.exit(code);
}
