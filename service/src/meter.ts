import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { Ledger } from "./ledger";
import { readAccessToken } from "./quota";
import type { MeterRow } from "./types";

const PREFIX = "anthropic-ratelimit-unified-";
const URL = "https://api.anthropic.com/v1/messages";
const BODY = {
  model: "claude-haiku-4-5-20251001",
  max_tokens: 1,
  system: "You are Claude Code, Anthropic's official CLI for Claude.",
  messages: [{ role: "user", content: "hi" }],
};

const num = (v: string | undefined): number | null => {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function parseHeaderEntries(raw: string): {
  rows: (ts: string) => MeterRow[];
  extras: Record<string, string>;
} {
  const all: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    if (k.startsWith(PREFIX)) all[k.slice(PREFIX.length)] = line.slice(i + 1).trim();
  }
  const windows = Object.keys(all)
    .filter((k) => k.endsWith("-utilization"))
    .map((k) => k.slice(0, -"-utilization".length));
  const used = new Set<string>();
  for (const w of windows)
    for (const s of ["utilization", "reset", "status"]) used.add(`${w}-${s}`);
  const hasOverall = "status" in all || "reset" in all;
  if (hasOverall) {
    used.add("status");
    used.add("reset");
  }
  const extras = Object.fromEntries(Object.entries(all).filter(([k]) => !used.has(k)));
  const rows = (ts: string): MeterRow[] => {
    const out: MeterRow[] = windows.map((w) => ({
      ts,
      source: "poll",
      window: w,
      utilization: num(all[`${w}-utilization`]),
      resetsAt: num(all[`${w}-reset`]),
      status: all[`${w}-status`] ?? null,
    }));
    if (hasOverall)
      out.push({
        ts,
        source: "poll",
        window: "overall",
        utilization: null,
        resetsAt: num(all.reset),
        status: all.status ?? null,
      });
    return out;
  };
  return { rows, extras };
}

export function parseHeaders(raw: string, ts: string): MeterRow[] {
  return parseHeaderEntries(raw).rows(ts);
}

const headersToText = (h: Headers): string => [...h].map(([k, v]) => `${k}: ${v}`).join("\n");

export async function pollOnce(
  ledger: Ledger,
  fetchImpl: typeof fetch = fetch,
  tokenImpl: () => string | null = () => {
    const r = readAccessToken();
    return r.ok ? r.token : null;
  },
): Promise<void> {
  const token = tokenImpl();
  if (!token) {
    console.error("quota-ledger: no oauth token available, skipping poll");
    return;
  }
  const ts = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  try {
    const res = await fetchImpl(URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "oauth-2025-04-20",
        "content-type": "application/json",
      },
      body: JSON.stringify(BODY),
      signal: AbortSignal.timeout(20_000),
    });
    const { rows, extras } = parseHeaderEntries(headersToText(res.headers));
    const meter = rows(ts);
    if (meter.length) ledger.insertMeter(meter);
    if (Object.keys(extras).length) ledger.insertMeterExtra(ts, extras);
    if (res.status !== 200) {
      console.error(`quota-ledger: poll returned HTTP ${res.status}`);
      return;
    }
    const body = (await res.json()) as {
      model?: string;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_creation_input_tokens?: number;
        cache_read_input_tokens?: number;
      };
    };
    const u = body.usage;
    if (!u) return;
    ledger.upsertUsage({
      source: "meter",
      dedupeKey: res.headers.get("request-id") ?? ts,
      ts,
      input: u.input_tokens ?? null,
      output: u.output_tokens ?? null,
      cacheWrite5m: u.cache_creation_input_tokens ?? null,
      cacheWrite1h: null,
      cacheRead: u.cache_read_input_tokens ?? null,
      model: body.model ?? BODY.model,
      exact: 1,
      costUsd: null,
      kind: null,
      sessionId: null,
      agentId: null,
      parentSessionId: null,
      agentType: null,
      spawnDepth: null,
      project: null,
      branch: null,
      pr: null,
      workKind: null,
      turnIndex: null,
    });
  } catch (e) {
    console.error(`quota-ledger: poll failed (${e instanceof Error ? e.name : "unknown"})`);
  }
}

type StatuslineLine = {
  ts?: string;
  rate_limits?: Record<string, { used_percentage?: number; resets_at?: number }> | null;
};

const WINDOW_MAP: Record<string, string> = { five_hour: "5h", seven_day: "7d" };

export function importStatuslineInbox(ledger: Ledger, path: string): number {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return 0;
  }
  try {
    const st = fstatSync(fd);
    const stored = ledger.getOffset(path);
    const start = stored && stored.offset <= st.size ? stored.offset : 0;
    const buf = Buffer.alloc(st.size - start);
    readSync(fd, buf, 0, buf.length, start);
    const end = buf.lastIndexOf(0x0a) + 1;
    const rows: MeterRow[] = [];
    for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
      if (!line) continue;
      let rec: StatuslineLine;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof rec !== "object" || rec === null || !rec.ts || !rec.rate_limits) continue;
      for (const [key, w] of Object.entries(rec.rate_limits)) {
        if (typeof w?.used_percentage !== "number") continue;
        rows.push({
          ts: rec.ts,
          source: "statusline",
          window: WINDOW_MAP[key] ?? key,
          utilization: w.used_percentage / 100,
          resetsAt: w.resets_at ?? null,
          status: null,
        });
      }
    }
    ledger.transaction(() => {
      ledger.insertMeter(rows);
      ledger.setOffset(path, start + end, Math.floor(st.mtimeMs));
    });
    return rows.length;
  } finally {
    closeSync(fd);
  }
}
