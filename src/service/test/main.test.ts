import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { formatStatus } from "../bin/status";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { acquireLock } from "../src/lock";
import {
  type CycleDeps,
  defaultConfig,
  defaultDeps,
  installShutdownHandlers,
  main,
  runCycle,
} from "../src/main";
import { pendingNotifications } from "../src/outbox";
import { QuotaPoller } from "../src/poller";
import { startSocketServer } from "../src/socket";

let dir: string;
let ledger: Ledger;
const none = async () => 0;
const stubs = (over: Partial<CycleDeps> = {}): CycleDeps => ({
  poll: none,
  statusline: none,
  inbox: none,
  claudeMem: none,
  modelCalls: none,
  transcripts: none,
  budget: () => 0,
  ...over,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ql-main-"));
  ledger = new Ledger(join(dir, "ledger.db"));
});
afterEach(() => {
  ledger.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("runCycle", () => {
  test("a throwing poller does not block other steps and is reported by name only", async () => {
    let ran = 0;
    const report = await runCycle(
      ledger,
      stubs({
        poll: async () => {
          throw new TypeError("secret-token-abc");
        },
        transcripts: async () => {
          ran++;
          return 3;
        },
        inbox: async () => 2,
      }),
    );
    expect(ran).toBe(1);
    expect(report.rows.transcripts).toBe(3);
    expect(report.rows.inbox).toBe(2);
    expect(report.errors).toEqual([{ step: "poll", name: "TypeError" }]);
    expect(JSON.stringify(report)).not.toContain("secret-token-abc");
  });

  test("runCycle runs the budget step last and reports its rows", async () => {
    const order: string[] = [];
    const record = (name: string) => async () => void order.push(name);
    const report = await runCycle(
      ledger,
      stubs({
        poll: record("poll"),
        transcripts: record("transcripts"),
        budget: () => {
          order.push("budget");
          return 2;
        },
      }),
    );
    expect(order.at(-1)).toBe("budget");
    expect(report.rows.budget).toBe(2);
  });

  test("a throwing budget step is reported in errors and later cycles still run", async () => {
    let calls = 0;
    const d = stubs({
      budget: () => {
        if (calls++ === 0) throw new RangeError("boom-secret");
        return 1;
      },
    });
    const first = await runCycle(ledger, d);
    expect(first.errors).toEqual([{ step: "budget", name: "RangeError" }]);
    expect(JSON.stringify(first)).not.toContain("boom-secret");
    const second = await runCycle(ledger, d);
    expect(second.errors).toEqual([]);
    expect(second.rows.budget).toBe(1);
  });

  test("a cycle interrupted mid-ingest then re-run has no duplicate or missing rows", async () => {
    const root = join(dir, "projects", "p");
    mkdirSync(root, { recursive: true });
    const files = [join(root, "a.jsonl"), join(root, "b.jsonl")];
    copyFileSync(join(import.meta.dir, "fixtures/session.jsonl"), files[0] as string);
    copyFileSync(join(import.meta.dir, "fixtures/subagent.jsonl"), files[1] as string);

    const reference = new Ledger(join(dir, "ref.db"));
    for (const f of files) await ingestFile(reference, f, {});
    const sum = (l: Ledger) =>
      l.db.query("SELECT count(*) AS n, sum(output) AS o FROM usage").get() as {
        n: number;
        o: number;
      };
    const expected = sum(reference);
    reference.db.close();
    expect(expected.n).toBeGreaterThan(0);

    const interrupted = stubs({
      transcripts: async (l) => {
        await ingestFile(l, files[0] as string, {});
        throw new Error("killed");
      },
    });
    const first = await runCycle(ledger, interrupted);
    expect(first.errors[0]?.step).toBe("transcripts");

    const second = stubs({
      transcripts: async (l) => {
        let n = 0;
        for (const f of files) n += (await ingestFile(l, f, {})).rows;
        return n;
      },
    });
    await runCycle(ledger, second);
    await runCycle(ledger, second);
    expect(sum(ledger)).toEqual(expected);
  });
});

describe("defaultConfig", () => {
  test("defaultConfig honors CLAUDE_LEDGER_DIR", () => {
    const c = defaultConfig({ CLAUDE_LEDGER_DIR: "/tmp/cl" });
    expect(c.dataDir).toBe("/tmp/cl");
    expect(c.ledgerPath).toBe("/tmp/cl/ledger.db");
    expect(c.lockPath).toBe("/tmp/cl/service.lock");
  });

  test("defaultConfig falls back to the app data folder and keeps read locations", () => {
    const c = defaultConfig({});
    const home = homedir();
    expect(c.dataDir).toBe(`${home}/Library/Application Support/Claude Ledger`);
    expect(c.legacyLedgerPath).toBe(`${home}/.claude/quota-ledger/ledger.db`);
    expect(c.transcriptsRoot).toBe(`${home}/.claude/projects`);
  });
});

describe("main", () => {
  test("the data folder is 0700 even when the socket fails to start", async () => {
    const dataDir = join(dir, "data");
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "");
    const config = {
      ...defaultConfig({ CLAUDE_LEDGER_DIR: dataDir }),
      socketDir: join(blocker, "s"),
      legacyLedgerPath: join(dir, "no-legacy.db"),
    };
    const original = console.error;
    console.error = () => undefined;
    try {
      await expect(main(config)).rejects.toThrow();
    } finally {
      console.error = original;
    }
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
  });

  test("a failure in main is logged to service.log before it rejects", async () => {
    const dataDir = join(dir, "data");
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "");
    const config = {
      ...defaultConfig({ CLAUDE_LEDGER_DIR: dataDir }),
      socketDir: join(blocker, "s"),
      legacyLedgerPath: join(dir, "no-legacy.db"),
    };
    const original = console.error;
    console.error = () => undefined;
    try {
      await expect(main(config)).rejects.toThrow();
    } finally {
      console.error = original;
    }
    expect(statSync(join(dataDir, "service.log")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dataDir, "service.log"), "utf8")).toContain("claude-ledger: fatal");
  });

  test("a failed legacy import leaves a marker and a usable fresh ledger", async () => {
    const dataDir = join(dir, "data");
    const legacy = join(dir, "legacy.db");
    writeFileSync(legacy, "garbage");
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "");
    const config = {
      ...defaultConfig({ CLAUDE_LEDGER_DIR: dataDir }),
      socketDir: join(blocker, "s"),
      legacyLedgerPath: legacy,
    };
    const original = console.error;
    const logs: string[] = [];
    console.error = (m: string) => void logs.push(m);
    try {
      await expect(main(config)).rejects.toThrow();
    } finally {
      console.error = original;
    }
    expect(existsSync(join(dataDir, "import-pending"))).toBe(true);
    expect(logs.some((l) => l.startsWith("claude-ledger: legacy import failed ("))).toBe(true);
    const fresh = new Ledger(config.ledgerPath);
    expect(fresh.getOffset("x")).toBeNull();
    fresh.db.close();
  });

  test("a second service exits without touching the live socket", async () => {
    const holder = Bun.spawn(["bun", "-e", "setTimeout(() => {}, 30000)", "claude-ledger-service"]);
    const config = defaultConfig({ CLAUDE_LEDGER_DIR: dir });
    const lock = acquireLock(config.lockPath, holder.pid);
    expect(lock.acquired).toBe(true);
    const first = await startSocketServer(config.socketDir, () => Response.json({ ok: true }));
    const logs: string[] = [];
    const original = console.error;
    console.error = (m: string) => void logs.push(m);
    let code: number | void;
    try {
      code = await main(config);
    } finally {
      console.error = original;
      holder.kill();
    }
    expect(code).toBe(0);
    expect(logs.some((l) => l.includes("already running"))).toBe(true);
    expect(readFileSync(join(dir, "service.log"), "utf8")).toContain("already running");
    const res = await fetch("http://x/health", { unix: first.path });
    expect(await res.json()).toEqual({ ok: true });
    first.stop();
  });
});

describe("defaultDeps", () => {
  test("defaultDeps includes budget, which fits and reconciles without error", async () => {
    const deps = defaultDeps(defaultConfig(), none, new QuotaPoller({ ledger }));
    expect(typeof deps.budget).toBe("function");
    expect(await deps.budget(ledger)).toBe(0);
  });

  test("budget queues a notification for a newly raised alert", async () => {
    const l = new Ledger(":memory:");
    l.insertMeter([
      {
        ts: new Date().toISOString().slice(0, 19),
        source: "poll",
        window: "5h",
        utilization: 0.9,
        resetsAt: null,
        status: null,
      },
    ]);
    const deps = defaultDeps(defaultConfig(), none, new QuotaPoller({ ledger: l }));
    expect(await deps.budget(l)).toBe(1);
    expect(pendingNotifications(l, new Date()).map((n) => n.kind)).toEqual(["five_hour"]);
  });
});

describe("formatStatus", () => {
  test("prints the latest fit line and active alerts, and handles empty tables", () => {
    const path = join(dir, "ledger.db");
    const empty = formatStatus(ledger, Date.now(), path);
    expect(empty).toContain("fit: (none)");
    expect(empty).toContain("alerts: (none)");
    ledger.db
      .query(
        "INSERT INTO fit_runs (ts, window_start, tpp, weighting, error, intervals, label) VALUES ('2026-11-11T10:00:00Z', 'w', 6100000, 'norm19', 0.05, 4, 'fitted')",
      )
      .run();
    ledger.db
      .query(
        "INSERT INTO alerts (kind, key, state, first_ts, last_ts) VALUES ('pace', 'wk', 'active', '2026-11-11T09:00:00Z', '2026-11-11T09:00:00Z')",
      )
      .run();
    const out = formatStatus(ledger, Date.now(), path);
    expect(out).toMatch(/fit: tpp 6100000 fitted error 0\.05 norm19/);
    expect(out).toMatch(/pace\s+wk\s+2026-11-11T09:00:00Z/);
  });

  test("prints not-created-yet when fit_runs and alerts tables are missing", () => {
    const raw = new Database(":memory:");
    raw.exec("CREATE TABLE meter_samples (ts TEXT, source TEXT, window TEXT, utilization REAL)");
    raw.exec("CREATE TABLE usage (source TEXT, ts TEXT)");
    raw.exec("CREATE TABLE unknown_shapes (shape TEXT, count INTEGER)");
    raw.exec("CREATE TABLE meter_extra (ts TEXT)");
    const out = formatStatus({ db: raw }, Date.now(), join(dir, "x.db"));
    expect(out).toContain("fit: (not created yet)");
    expect(out).toContain("alerts: (not created yet)");
  });

  test("shows meter per window, source counts, unknown shapes, lag, db path", () => {
    ledger.insertMeter([
      {
        ts: "2026-11-11T10:00:00Z",
        source: "poll",
        window: "7d",
        utilization: 0.42,
        resetsAt: 1,
        status: "allowed",
      },
      {
        ts: "2026-11-11T10:05:00Z",
        source: "statusline",
        window: "5h",
        utilization: 0.1,
        resetsAt: 2,
        status: null,
      },
    ]);
    ledger.insertMeterExtra("2026-11-11T10:00:00Z", { foo: "1" });
    ledger.countUnknown("weird_shape");
    ledger.db
      .query(
        "INSERT INTO usage (source, dedupe_key, ts, exact) VALUES ('transcript', 'k', '2026-11-11T10:00:00Z', 1)",
      )
      .run();
    ledger.db
      .query(
        "INSERT INTO usage (source, dedupe_key, ts, exact) VALUES ('spawn:x', 'k', '2026-11-11T10:09:00Z', 1)",
      )
      .run();
    const out = formatStatus(ledger, Date.parse("2026-11-11T10:10:00Z"), join(dir, "ledger.db"));
    expect(out).toMatch(/7d\s+0\.42\s+poll/);
    expect(out).toMatch(/5h\s+0\.1\s+statusline/);
    expect(out).toContain("0.42");
    expect(out).toContain("5h");
    expect(out).toMatch(/transcript\s+1/);
    expect(out).toContain("weird_shape");
    expect(out).toMatch(/meter_extra\s+1/);
    expect(out).toMatch(/lag\D+600/);
    expect(out).toContain("ledger.db");
  });
});

test("importing main.ts has no side effects", async () => {
  const p = Bun.spawn(
    [
      "bun",
      "-e",
      `await import("${join(import.meta.dir, "../src/main.ts")}"); console.log("imported")`,
    ],
    { env: { ...process.env, HOME: dir }, stdout: "pipe", stderr: "pipe" },
  );
  const out = await new Response(p.stdout).text();
  await p.exited;
  expect(out.trim()).toBe("imported");
  expect(await Bun.file(join(dir, ".claude/quota-ledger/ledger.db")).exists()).toBe(false);
});

describe("installShutdownHandlers", () => {
  test("SIGHUP shuts down with a non-zero code so launchd restarts the service; SIGTERM and SIGINT exit 0", () => {
    const handlers = new Map<string, () => void>();
    const codes: number[] = [];
    installShutdownHandlers(
      (signal, handler) => void handlers.set(signal, handler),
      (code) => {
        codes.push(code);
      },
    );
    const exitFor = (signal: string) => {
      const before = codes.length;
      handlers.get(signal)?.();
      return codes.slice(before);
    };
    expect([...handlers.keys()].sort()).toEqual(["SIGHUP", "SIGINT", "SIGTERM"]);
    expect(exitFor("SIGHUP")).toEqual([75]);
    expect(exitFor("SIGTERM")).toEqual([0]);
    expect(exitFor("SIGINT")).toEqual([0]);
  });
});

describe("service plist", () => {
  test("KeepAlive restarts only after an unsuccessful exit", () => {
    const plist = join(
      import.meta.dir,
      "../../app/LaunchAgents/com.joeblackwaslike.ClaudeLedger.service.plist",
    );
    const json = JSON.parse(
      Bun.spawnSync(["plutil", "-convert", "json", "-o", "-", plist]).stdout.toString(),
    );
    expect(json.KeepAlive).toEqual({ SuccessfulExit: false });
  });
});
