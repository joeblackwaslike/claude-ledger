import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import { QuotaPoller } from "../src/poller";
import type { TokenRead, UsageResult } from "../src/quota";

const MIN = 60_000;
const T0 = Date.parse("2026-12-01T12:00:00Z");
const RESET_5H = 1_790_000_000;
const RESET_7D = 1_790_500_000;

const okResult = (five = 11, week = 21): UsageResult => ({
  kind: "ok",
  fiveHour: { usedPct: five, resetsAt: RESET_5H },
  weekly: { usedPct: week, resetsAt: RESET_7D },
});

const newLedger = () => new Ledger(join(mkdtempSync(join(tmpdir(), "ql-")), "l.db"));
const meterRows = (l: Ledger) =>
  l.db.query("SELECT * FROM meter_samples ORDER BY ts, window").all() as Record<string, unknown>[];

const rig = (
  script: UsageResult[] | (() => UsageResult),
  token: TokenRead = { ok: true, token: "tok" },
) => {
  let clock = T0;
  let calls = 0;
  const ledger = newLedger();
  const next =
    typeof script === "function"
      ? script
      : () => script[Math.min(calls - 1, script.length - 1)] as UsageResult;
  const poller = new QuotaPoller({
    ledger,
    readToken: () => token,
    fetchUsage: async () => {
      calls++;
      return next();
    },
    now: () => new Date(clock),
  });
  return {
    ledger,
    poller,
    calls: () => calls,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
};

describe("QuotaPoller", () => {
  test("keeps the plan from the latest token read in memory only", async () => {
    const { poller, ledger } = rig([okResult()], { ok: true, token: "tok", plan: "max" });
    expect(poller.plan()).toBeNull();
    await poller.pollIfDue();
    expect(poller.plan()).toBe("max");
    expect(JSON.stringify(poller.snapshot())).not.toContain("max");
    expect(JSON.stringify(ledger.db.query("SELECT * FROM meter_samples").all())).not.toContain(
      "max",
    );
  });

  test("forgets the plan once the token read fails", async () => {
    let token: TokenRead = { ok: true, token: "tok", plan: "max" };
    let clock = T0;
    const poller = new QuotaPoller({
      ledger: newLedger(),
      readToken: () => token,
      fetchUsage: async () => okResult(),
      now: () => new Date(clock),
    });
    await poller.pollIfDue();
    expect(poller.plan()).toBe("max");
    token = { ok: false, state: "no-credentials" };
    clock += 5 * MIN;
    await poller.pollIfDue();
    expect(poller.plan()).toBeNull();
  });

  test("snapshot before any poll is starting", () => {
    const { poller } = rig([okResult()]);
    expect(poller.snapshot()).toMatchObject({
      state: "starting",
      fiveHour: null,
      weekly: null,
      fetchedAt: null,
      stale: false,
    });
  });

  test("first pollIfDue fetches and records 5h and 7d meter rows", async () => {
    const { poller, ledger, calls } = rig([okResult(11, 21)]);
    const snap = await poller.pollIfDue();
    expect(calls()).toBe(1);
    expect(snap).toMatchObject({
      state: "ok",
      reason: null,
      fetchedAt: "2026-12-01T12:00:00Z",
      stale: false,
      fiveHour: { usedPct: 11, resetsAt: RESET_5H },
      weekly: { usedPct: 21, resetsAt: RESET_7D },
    });
    expect(meterRows(ledger)).toEqual([
      {
        ts: "2026-12-01T12:00:00Z",
        source: "poll",
        window: "5h",
        utilization: 0.11,
        resets_at: RESET_5H,
        status: null,
      },
      {
        ts: "2026-12-01T12:00:00Z",
        source: "poll",
        window: "7d",
        utilization: 0.21,
        resets_at: RESET_7D,
        status: null,
      },
    ]);
  });

  test("a response without a five-hour window records only 7d", async () => {
    const { poller, ledger } = rig([
      { kind: "ok", fiveHour: null, weekly: { usedPct: 5, resetsAt: RESET_7D } },
    ]);
    await poller.pollIfDue();
    expect(meterRows(ledger).map((r) => r.window)).toEqual(["7d"]);
  });

  test("does not fetch again before 5 minutes", async () => {
    const { poller, calls, advance } = rig([okResult()]);
    await poller.pollIfDue();
    advance(5 * MIN - 1000);
    await poller.pollIfDue();
    expect(calls()).toBe(1);
    advance(1000);
    await poller.pollIfDue();
    expect(calls()).toBe(2);
  });

  test("429 backs off and keeps the last good reading", async () => {
    const { poller, calls, advance } = rig([
      okResult(11, 21),
      { kind: "rate-limited", retryAfterS: 120 },
    ]);
    await poller.pollIfDue();
    advance(5 * MIN);
    const snap = await poller.pollIfDue();
    expect(snap).toMatchObject({ state: "rate-limited", weekly: { usedPct: 21 }, stale: false });
    expect(snap.nextPollAt).toBe(new Date(T0 + 15 * MIN).toISOString());
    advance(9 * MIN + 59_000);
    await poller.pollIfDue();
    expect(calls()).toBe(2);
    expect(poller.snapshot().stale).toBe(false);
    advance(1000);
    await poller.pollIfDue();
    expect(calls()).toBe(3);
  });

  test("stale turns true 15 minutes after the last good fetch", async () => {
    const { poller, advance } = rig([okResult()]);
    await poller.pollIfDue();
    advance(15 * MIN - 1000);
    expect(poller.snapshot().stale).toBe(false);
    advance(1000);
    expect(poller.snapshot().stale).toBe(true);
  });

  test("repeated 429s double the wait up to one hour", async () => {
    const { poller, advance, now } = rig([{ kind: "rate-limited", retryAfterS: null }]);
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      const snap = await poller.pollIfDue();
      const wait = Date.parse(snap.nextPollAt) - now();
      waits.push(wait / MIN);
      advance(wait);
    }
    expect(waits).toEqual([10, 20, 40, 60, 60]);
  });

  test("Retry-After longer than the backoff wins", async () => {
    const { poller } = rig([{ kind: "rate-limited", retryAfterS: 5400 }]);
    const snap = await poller.pollIfDue();
    expect(snap.nextPollAt).toBe(new Date(T0 + 90 * MIN).toISOString());
  });

  test("a success resets the backoff", async () => {
    const results: UsageResult[] = [
      { kind: "rate-limited", retryAfterS: null },
      { kind: "rate-limited", retryAfterS: null },
      okResult(),
      { kind: "rate-limited", retryAfterS: null },
    ];
    let i = 0;
    const { poller, advance, now } = rig(() => results[i++] as UsageResult);
    const waits: number[] = [];
    for (let n = 0; n < 4; n++) {
      const snap = await poller.pollIfDue();
      const wait = Date.parse(snap.nextPollAt) - now();
      waits.push(wait / MIN);
      advance(wait);
    }
    expect(waits).toEqual([10, 20, 5, 10]);
  });

  test("expired keeps the last numbers and polls again in 5 minutes", async () => {
    const { poller, advance } = rig([okResult(), { kind: "expired" }]);
    await poller.pollIfDue();
    advance(5 * MIN);
    const snap = await poller.pollIfDue();
    expect(snap).toMatchObject({ state: "expired", weekly: { usedPct: 21 } });
  });

  test("an unavailable fetch keeps the last numbers and carries the reason", async () => {
    const { poller, advance } = rig([okResult(), { kind: "unavailable", reason: "network error" }]);
    await poller.pollIfDue();
    advance(5 * MIN);
    const snap = await poller.pollIfDue();
    expect(snap).toMatchObject({
      state: "unavailable",
      reason: "network error",
      weekly: { usedPct: 21 },
    });
  });

  test("no-credentials keeps the last numbers and skips the network", async () => {
    let token: TokenRead = { ok: true, token: "tok" };
    let calls = 0;
    let clock = T0;
    const poller = new QuotaPoller({
      ledger: newLedger(),
      readToken: () => token,
      fetchUsage: async () => {
        calls++;
        return okResult();
      },
      now: () => new Date(clock),
    });
    await poller.pollIfDue();
    token = { ok: false, state: "no-credentials" };
    clock += 5 * MIN;
    const snap = await poller.pollIfDue();
    expect(calls).toBe(1);
    expect(snap).toMatchObject({ state: "no-credentials", weekly: { usedPct: 21 } });
  });

  test("an unreadable keychain is unavailable with its reason and no fetch", async () => {
    const { poller, calls } = rig([okResult()], {
      ok: false,
      state: "unavailable",
      reason: "keychain read timed out",
    });
    const snap = await poller.pollIfDue();
    expect(calls()).toBe(0);
    expect(snap).toMatchObject({ state: "unavailable", reason: "keychain read timed out" });
  });

  test("refreshNow is refused within 60 seconds of a fetch", async () => {
    const { poller, calls, advance } = rig([okResult()]);
    await poller.pollIfDue();
    advance(30_000);
    const refused = await poller.refreshNow();
    expect(refused).toMatchObject({ accepted: false, retryInS: 30 });
    expect(calls()).toBe(1);
    advance(30_000);
    const accepted = await poller.refreshNow();
    expect(accepted.accepted).toBe(true);
    expect(calls()).toBe(2);
  });

  test("refreshNow is refused during 429 backoff", async () => {
    const { poller, calls, advance } = rig([{ kind: "rate-limited", retryAfterS: null }]);
    await poller.pollIfDue();
    advance(2 * MIN);
    const refused = await poller.refreshNow();
    expect(refused.accepted).toBe(false);
    expect(refused.retryInS).toBe(8 * 60);
    expect(calls()).toBe(1);
  });

  test("a restart reloads the last good reading from the ledger", async () => {
    const first = rig([okResult(11, 21)]);
    await first.poller.pollIfDue();
    const second = new QuotaPoller({ ledger: first.ledger, now: () => new Date(T0 + MIN) });
    expect(second.snapshot()).toMatchObject({
      state: "starting",
      fetchedAt: "2026-12-01T12:00:00Z",
      fiveHour: { usedPct: 11, resetsAt: RESET_5H },
      weekly: { usedPct: 21, resetsAt: RESET_7D },
    });
  });

  test("a restart ignores statusline rows", () => {
    const ledger = newLedger();
    ledger.insertMeter([
      {
        ts: "2026-12-01T11:59:00Z",
        source: "statusline",
        window: "7d",
        utilization: 0.5,
        resetsAt: 1,
        status: null,
      },
    ]);
    const poller = new QuotaPoller({ ledger, now: () => new Date(T0) });
    expect(poller.snapshot().weekly).toBeNull();
  });

  test("a restart one minute after a fetch does not fetch again for 4 minutes", async () => {
    const first = rig([okResult()]);
    await first.poller.pollIfDue();
    let clock = T0 + MIN;
    let calls = 0;
    const second = new QuotaPoller({
      ledger: first.ledger,
      readToken: () => ({ ok: true, token: "tok" }),
      fetchUsage: async () => {
        calls++;
        return okResult();
      },
      now: () => new Date(clock),
    });
    await second.pollIfDue();
    clock = T0 + 5 * MIN - 1000;
    await second.pollIfDue();
    expect(calls).toBe(0);
    clock = T0 + 5 * MIN;
    await second.pollIfDue();
    expect(calls).toBe(1);
  });

  test("polling from a 30 second tick with slow fetches never leaves a gap over 5m30s", async () => {
    let clock = T0;
    const fetchTimes: number[] = [];
    const poller = new QuotaPoller({
      ledger: newLedger(),
      readToken: () => ({ ok: true, token: "tok" }),
      fetchUsage: async () => {
        fetchTimes.push(clock);
        clock += 40;
        return okResult();
      },
      now: () => new Date(clock),
    });
    for (let i = 0; i < 120; i++) {
      await poller.pollIfDue();
      clock += 30_000 - (i % 3);
    }
    const gaps = fetchTimes.slice(1).map((t, i) => t - (fetchTimes[i] as number));
    expect(fetchTimes.length).toBeGreaterThan(10);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(5 * MIN + 30_000);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(5 * MIN);
  });

  test("never fetches more than once per 5 minutes across 24 simulated hours", async () => {
    const { poller, calls, advance } = rig([okResult()]);
    for (let i = 0; i < 24 * 120; i++) {
      await poller.pollIfDue();
      advance(30_000);
    }
    expect(calls()).toBeLessThanOrEqual(289);
    expect(calls()).toBeGreaterThan(280);
  });
});
