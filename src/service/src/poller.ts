import type { Ledger } from "./ledger";
import {
  fetchUsage as fetchUsageDefault,
  readAccessToken,
  type TokenRead,
  type UsageResult,
  type Window,
} from "./quota";
import type { MeterRow } from "./types";

export type QuotaState =
  | "starting"
  | "ok"
  | "no-credentials"
  | "expired"
  | "rate-limited"
  | "unavailable";

export type QuotaSnapshot = {
  state: QuotaState;
  reason: string | null;
  fetchedAt: string | null;
  stale: boolean;
  fiveHour: Window | null;
  weekly: Window | null;
  nextPollAt: string;
};

export const POLL_MS = 300_000;
export const BACKOFF_CAP_MS = 3_600_000;
export const REFRESH_MIN_GAP_MS = 60_000;
export const STALE_AFTER_MS = 900_000;

type Options = {
  ledger: Ledger;
  readToken?: () => TokenRead;
  fetchUsage?: (token: string) => Promise<UsageResult>;
  now?: () => Date;
  log?: (message: string) => void;
};

type MeterRecord = {
  ts: string;
  window: string;
  utilization: number | null;
  resets_at: number | null;
};

const isoSeconds = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

const toWindow = (r: MeterRecord | undefined): Window | null =>
  r && r.utilization !== null && r.resets_at !== null
    ? { usedPct: r.utilization * 100, resetsAt: r.resets_at }
    : null;

export class QuotaPoller {
  private readonly ledger: Ledger;
  private readonly readToken: () => TokenRead;
  private readonly fetchUsage: (token: string) => Promise<UsageResult>;
  private readonly now: () => Date;
  private readonly log: (message: string) => void;
  private latestPlan: string | null = null;
  private state: QuotaState = "starting";
  private reason: string | null = null;
  private fetchedAtMs: number | null = null;
  private fiveHour: Window | null = null;
  private weekly: Window | null = null;
  private nextPollMs: number;
  private lastFetchMs: number | null = null;
  private backoffMs = 0;
  private inflight: Promise<QuotaSnapshot> | null = null;

  constructor(o: Options) {
    this.ledger = o.ledger;
    this.readToken = o.readToken ?? readAccessToken;
    this.fetchUsage = o.fetchUsage ?? ((t) => fetchUsageDefault(t));
    this.now = o.now ?? (() => new Date());
    this.log = o.log ?? (() => undefined);
    this.nextPollMs = this.now().getTime();
    this.reload();
    if (this.fetchedAtMs !== null)
      this.nextPollMs = Math.max(this.nextPollMs, this.fetchedAtMs + POLL_MS);
  }

  snapshot(): QuotaSnapshot {
    const nowMs = this.now().getTime();
    return {
      state: this.state,
      reason: this.reason,
      fetchedAt: this.fetchedAtMs === null ? null : isoSeconds(this.fetchedAtMs),
      stale: this.fetchedAtMs !== null && nowMs - this.fetchedAtMs >= STALE_AFTER_MS,
      fiveHour: this.fiveHour,
      weekly: this.weekly,
      nextPollAt: new Date(this.nextPollMs).toISOString(),
    };
  }

  /** Subscription plan from the latest credentials read; memory only, never stored or logged. */
  plan(): string | null {
    return this.latestPlan;
  }

  pollIfDue(): Promise<QuotaSnapshot> {
    if (this.inflight) return this.inflight;
    if (this.now().getTime() < this.nextPollMs) return Promise.resolve(this.snapshot());
    return this.run();
  }

  async refreshNow(): Promise<{ accepted: boolean; snapshot: QuotaSnapshot; retryInS: number }> {
    const nowMs = this.now().getTime();
    const gapEnd = this.lastFetchMs === null ? 0 : this.lastFetchMs + REFRESH_MIN_GAP_MS;
    const backoffEnd = this.state === "rate-limited" ? this.nextPollMs : 0;
    const waitMs = Math.max(gapEnd, backoffEnd) - nowMs;
    if (this.inflight || waitMs > 0) {
      return {
        accepted: false,
        snapshot: this.snapshot(),
        retryInS: Math.max(1, Math.ceil(waitMs / 1000)),
      };
    }
    return { accepted: true, snapshot: await this.run(), retryInS: 0 };
  }

  private run(): Promise<QuotaSnapshot> {
    this.inflight = this.poll().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async poll(): Promise<QuotaSnapshot> {
    const startMs = this.now().getTime();
    const token = this.readToken();
    if (!token.ok) {
      this.latestPlan = null;
      this.state = token.state;
      this.reason = token.state === "unavailable" ? token.reason : null;
      this.nextPollMs = startMs + POLL_MS;
      this.log(`quota poll skipped: ${this.reason ?? token.state}`);
      return this.snapshot();
    }
    this.latestPlan = token.plan ?? null;
    this.lastFetchMs = startMs;
    const result = await this.fetchUsage(token.token);
    this.apply(result, startMs, this.now().getTime());
    return this.snapshot();
  }

  private apply(result: UsageResult, startMs: number, nowMs: number): void {
    this.reason = null;
    this.nextPollMs = startMs + POLL_MS;
    if (result.kind === "ok") {
      this.state = "ok";
      this.backoffMs = 0;
      this.fiveHour = result.fiveHour;
      this.weekly = result.weekly;
      this.fetchedAtMs = nowMs;
      this.record(nowMs, result);
      return;
    }
    if (result.kind === "rate-limited") {
      this.state = "rate-limited";
      this.backoffMs = Math.min(BACKOFF_CAP_MS, this.backoffMs ? this.backoffMs * 2 : 2 * POLL_MS);
      this.nextPollMs = startMs + Math.max(this.backoffMs, (result.retryAfterS ?? 0) * 1000);
      this.log(`quota poll rate-limited, next in ${Math.round((this.nextPollMs - nowMs) / 1000)}s`);
      return;
    }
    if (result.kind === "expired") {
      this.state = "expired";
      this.log("quota poll: token expired");
      return;
    }
    this.state = "unavailable";
    this.reason = result.reason;
    this.log(`quota poll unavailable: ${result.reason}`);
  }

  private record(nowMs: number, result: Extract<UsageResult, { kind: "ok" }>): void {
    const ts = isoSeconds(nowMs);
    const row = (window: string, w: Window): MeterRow => ({
      ts,
      source: "poll",
      window,
      utilization: w.usedPct / 100,
      resetsAt: w.resetsAt,
      status: null,
    });
    const rows = [row("7d", result.weekly)];
    if (result.fiveHour) rows.unshift(row("5h", result.fiveHour));
    this.ledger.insertMeter(rows);
  }

  private reload(): void {
    const latest = this.ledger.db
      .query("SELECT MAX(ts) AS ts FROM meter_samples WHERE source = 'poll' AND window = '7d'")
      .get() as { ts: string | null } | null;
    if (!latest?.ts) return;
    const rows = this.ledger.db
      .query(
        "SELECT ts, window, utilization, resets_at FROM meter_samples WHERE source = 'poll' AND ts = ? AND window IN ('5h', '7d')",
      )
      .all(latest.ts) as MeterRecord[];
    const weekly = toWindow(rows.find((r) => r.window === "7d"));
    if (!weekly) return;
    this.weekly = weekly;
    this.fiveHour = toWindow(rows.find((r) => r.window === "5h"));
    this.fetchedAtMs = Date.parse(latest.ts);
  }
}
