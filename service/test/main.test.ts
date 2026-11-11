import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatStatus } from "../bin/status";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { type CycleDeps, runCycle } from "../src/main";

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

  test("a cycle interrupted mid-ingest then re-run has no duplicate or missing rows", async () => {
    const root = join(dir, "projects", "p");
    mkdirSync(root, { recursive: true });
    const files = [join(root, "a.jsonl"), join(root, "b.jsonl")];
    copyFileSync(join(import.meta.dir, "fixtures/session.jsonl"), files[0] as string);
    copyFileSync(join(import.meta.dir, "fixtures/subagent.jsonl"), files[1] as string);
    const opts = { prLookup: async () => null };

    const reference = new Ledger(join(dir, "ref.db"));
    for (const f of files) await ingestFile(reference, f, opts);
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
        await ingestFile(l, files[0] as string, opts);
        throw new Error("killed");
      },
    });
    const first = await runCycle(ledger, interrupted);
    expect(first.errors[0]?.step).toBe("transcripts");

    const second = stubs({
      transcripts: async (l) => {
        let n = 0;
        for (const f of files) n += (await ingestFile(l, f, opts)).rows;
        return n;
      },
    });
    await runCycle(ledger, second);
    await runCycle(ledger, second);
    expect(sum(ledger)).toEqual(expected);
  });
});

describe("formatStatus", () => {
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
