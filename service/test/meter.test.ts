import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import { importStatuslineInbox, parseHeaderEntries, parseHeaders, pollOnce } from "../src/meter";

const fx = (n: string) => readFileSync(join(import.meta.dir, "fixtures", n), "utf8");
const TS = "2026-11-11T06:30:34Z";
const newLedger = () => new Ledger(join(mkdtempSync(join(tmpdir(), "ql-")), "l.db"));
const meterRows = (l: Ledger) =>
  l.db.query("SELECT * FROM meter_samples ORDER BY window").all() as Record<string, unknown>[];

describe("parseHeaders", () => {
  test("7d only yields one 7d row plus overall", () => {
    const rows = parseHeaders(fx("headers-7d-only.txt"), TS);
    const w = rows.filter((r) => r.window !== "overall");
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({
      window: "7d",
      utilization: 0.05,
      resetsAt: 1794942000,
      status: "allowed",
      source: "poll",
    });
    expect(rows.find((r) => r.window === "overall")).toMatchObject({
      utilization: null,
      resetsAt: 1794942000,
      status: "allowed",
    });
  });
  test("7d + 5h yields two window rows", () => {
    const rows = parseHeaders(fx("headers-7d-5h.txt"), TS).filter((r) => r.window !== "overall");
    expect(rows.map((r) => r.window).sort()).toEqual(["5h", "7d"]);
  });
  test("unfamiliar 1h window is detected", () => {
    const raw =
      "anthropic-ratelimit-unified-1h-utilization: 0.2\r\nanthropic-ratelimit-unified-1h-reset: 5\r\n";
    expect(parseHeaders(raw, TS)).toEqual([
      { ts: TS, source: "poll", window: "1h", utilization: 0.2, resetsAt: 5, status: null },
    ]);
  });
  test("extras exclude window and overall keys", () => {
    expect(parseHeaderEntries(fx("headers-7d-only.txt")).extras).toEqual({
      "representative-claim": "seven_day",
      "fallback-percentage": "0.5",
      "overage-status": "rejected",
      "overage-disabled-reason": "org_level_disabled",
    });
  });
});

const hdr = (extra: Record<string, string> = {}) =>
  new Headers({
    "anthropic-ratelimit-unified-7d-utilization": "0.1",
    "anthropic-ratelimit-unified-7d-reset": "100",
    "anthropic-ratelimit-unified-7d-status": "allowed",
    "anthropic-ratelimit-unified-overage-status": "rejected",
    ...extra,
  });

describe("pollOnce", () => {
  test("200 writes meter, extras and usage row", async () => {
    process.env.CLAUDE_OAUTH_TOKEN = "t";
    const l = newLedger();
    const f = (async () =>
      new Response(JSON.stringify({ model: "m", usage: { input_tokens: 8, output_tokens: 1 } }), {
        status: 200,
        headers: hdr({ "request-id": "req_1" }),
      })) as unknown as typeof fetch;
    await pollOnce(l, f);
    expect(meterRows(l).map((r) => r.window)).toEqual(["7d"]);
    expect(l.db.query("SELECT key FROM meter_extra").all()).toEqual([{ key: "overage-status" }]);
    expect(l.db.query("SELECT source, dedupe_key, exact, input, output FROM usage").all()).toEqual([
      { source: "meter", dedupe_key: "req_1", exact: 1, input: 8, output: 1 },
    ]);
  });
  test("429 without headers writes nothing and does not throw", async () => {
    process.env.CLAUDE_OAUTH_TOKEN = "t";
    const l = newLedger();
    await pollOnce(l, (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch);
    expect(meterRows(l)).toHaveLength(0);
  });
  test("429 with headers records meter but no usage", async () => {
    process.env.CLAUDE_OAUTH_TOKEN = "t";
    const l = newLedger();
    await pollOnce(
      l,
      (async () => new Response("{}", { status: 429, headers: hdr() })) as unknown as typeof fetch,
    );
    expect(meterRows(l)).toHaveLength(1);
    expect(l.db.query("SELECT * FROM usage").all()).toHaveLength(0);
  });
  test("thrown fetch writes nothing and does not throw", async () => {
    process.env.CLAUDE_OAUTH_TOKEN = "t";
    const l = newLedger();
    await pollOnce(l, (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch);
    expect(meterRows(l)).toHaveLength(0);
  });
  test("missing token never calls fetch", async () => {
    delete process.env.CLAUDE_OAUTH_TOKEN;
    const l = newLedger();
    let called = false;
    await pollOnce(
      l,
      (async () => {
        called = true;
        return new Response("{}");
      }) as unknown as typeof fetch,
      () => null,
    );
    expect(called).toBe(false);
  });
});

describe("importStatuslineInbox", () => {
  const line = (rl: unknown) =>
    `${JSON.stringify({ ts: TS, source: "statusline", session: "s", model: "m", rate_limits: rl })}\n`;
  test("converts, is offset-resumable, ignores null", () => {
    const l = newLedger();
    const p = join(mkdtempSync(join(tmpdir(), "ql-")), "statusline.jsonl");
    writeFileSync(
      p,
      line({
        five_hour: { used_percentage: 31, resets_at: 9 },
        seven_day: { used_percentage: 5, resets_at: 10 },
      }) + line(null),
    );
    expect(importStatuslineInbox(l, p)).toBe(2);
    expect(importStatuslineInbox(l, p)).toBe(0);
    appendFileSync(
      p,
      line({ five_hour: { used_percentage: 40, resets_at: 9 } }).replace(
        TS,
        "2026-11-11T07:00:00Z",
      ),
    );
    expect(importStatuslineInbox(l, p)).toBe(1);
    const rows = meterRows(l);
    expect(rows.find((r) => r.window === "7d")).toMatchObject({
      source: "statusline",
      utilization: 0.05,
      resets_at: 10,
    });
    expect(rows.filter((r) => r.window === "5h")).toHaveLength(2);
  });
  test("missing file returns 0", () => {
    expect(importStatuslineInbox(newLedger(), "/nonexistent/x.jsonl")).toBe(0);
  });
});
