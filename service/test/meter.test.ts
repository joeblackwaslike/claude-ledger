import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger";
import { importStatuslineInbox, parseHeaderEntries, parseHeaders, pollOnce } from "../src/meter";
import { readToken } from "../src/token";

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

const TOK = () => "sekrit-token";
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
    const l = newLedger();
    const f = (async () =>
      new Response(JSON.stringify({ model: "m", usage: { input_tokens: 8, output_tokens: 1 } }), {
        status: 200,
        headers: hdr({ "request-id": "req_1" }),
      })) as unknown as typeof fetch;
    await pollOnce(l, f, TOK);
    expect(meterRows(l).map((r) => r.window)).toEqual(["7d"]);
    expect(l.db.query("SELECT key FROM meter_extra").all()).toEqual([{ key: "overage-status" }]);
    expect(l.db.query("SELECT source, dedupe_key, exact, input, output FROM usage").all()).toEqual([
      { source: "meter", dedupe_key: "req_1", exact: 1, input: 8, output: 1 },
    ]);
  });
  test("429 without headers writes nothing and does not throw", async () => {
    const l = newLedger();
    await pollOnce(
      l,
      (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch,
      TOK,
    );
    expect(meterRows(l)).toHaveLength(0);
  });
  test("429 with headers records meter but no usage", async () => {
    const l = newLedger();
    await pollOnce(
      l,
      (async () => new Response("{}", { status: 429, headers: hdr() })) as unknown as typeof fetch,
      TOK,
    );
    expect(meterRows(l)).toHaveLength(1);
    expect(l.db.query("SELECT * FROM usage").all()).toHaveLength(0);
  });
  test("thrown fetch writes nothing and does not throw", async () => {
    const l = newLedger();
    await pollOnce(
      l,
      (async () => {
        throw new Error("boom");
      }) as unknown as typeof fetch,
      TOK,
    );
    expect(meterRows(l)).toHaveLength(0);
  });
  test("missing token never calls fetch", async () => {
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

const fetchOf = (res: () => Response, seen?: { url: unknown; init?: RequestInit | undefined }[]) =>
  (async (url: unknown, init?: RequestInit) => {
    seen?.push({ url, init });
    return res();
  }) as unknown as typeof fetch;

const captureStderr = async (fn: () => Promise<void>): Promise<string> => {
  const errs: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => {
    errs.push(a.join(" "));
  };
  try {
    await fn();
  } finally {
    console.error = orig;
  }
  return errs.join("\n");
};

describe("pollOnce extra", () => {
  test("request shape, and token never reaches stderr", async () => {
    const seen: { url: unknown; init?: RequestInit | undefined }[] = [];
    const err = await captureStderr(() =>
      pollOnce(
        newLedger(),
        fetchOf(() => new Response("{}", { status: 401 }), seen),
        TOK,
      ),
    );
    const init = seen[0]?.init as RequestInit;
    const h = init.headers as Record<string, string>;
    expect(seen[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(h.Authorization).toBe("Bearer sekrit-token");
    expect(h["anthropic-beta"]).toBe("oauth-2025-04-20");
    expect(h["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("claude-haiku-4-5-20251001");
    expect(body.max_tokens).toBe(1);
    expect(body.system).toBe("You are Claude Code, Anthropic's official CLI for Claude.");
    expect(err.length).toBeGreaterThan(0);
    expect(err).not.toContain("sekrit-token");
  });
  test("401 writes nothing", async () => {
    const l = newLedger();
    await captureStderr(() =>
      pollOnce(
        l,
        fetchOf(() => new Response("{}", { status: 401 })),
        TOK,
      ),
    );
    expect(meterRows(l)).toHaveLength(0);
    expect(l.db.query("SELECT * FROM usage").all()).toHaveLength(0);
  });
  test("cache_creation_input_tokens maps to cacheWrite5m", async () => {
    const l = newLedger();
    const res = () =>
      new Response(
        JSON.stringify({
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: 7,
            cache_read_input_tokens: 3,
          },
        }),
        { status: 200, headers: hdr({ "request-id": "r2" }) },
      );
    await pollOnce(l, fetchOf(res), TOK);
    expect(l.db.query("SELECT cache_write_5m AS w, cache_read AS r FROM usage").get()).toEqual({
      w: 7,
      r: 3,
    });
  });
  test("thrown error message is not logged", async () => {
    const err = await captureStderr(() =>
      pollOnce(
        newLedger(),
        (async () => {
          throw new Error("leaks sekrit-token");
        }) as unknown as typeof fetch,
        TOK,
      ),
    );
    expect(err).not.toContain("sekrit-token");
  });
});

describe("readToken", () => {
  test("uses injected exec, then env fallback, never the real Keychain", () => {
    const calls: string[][] = [];
    const ok = (_c: string, a: string[]) => {
      calls.push(a);
      return "kc-token\n";
    };
    expect(readToken(ok, {})).toBe("kc-token");
    expect(calls[0]).toEqual(["find-generic-password", "-s", "quota-ledger-oauth", "-w"]);
    const fail = () => {
      throw new Error("no item");
    };
    expect(readToken(fail, { CLAUDE_OAUTH_TOKEN: " env-token " })).toBe("env-token");
    expect(readToken(fail, {})).toBeNull();
  });
});

describe("importStatuslineInbox robustness", () => {
  const good = (ts: string) =>
    `${JSON.stringify({ ts, rate_limits: { seven_day: { used_percentage: 5, resets_at: 1 } } })}\n`;
  const tmpFile = () => join(mkdtempSync(join(tmpdir(), "ql-")), "s.jsonl");
  test("null, number and garbled lines are skipped and offset advances", () => {
    const l = newLedger();
    const p = tmpFile();
    writeFileSync(
      p,
      `${good("2026-11-11T01:00:00Z")}null\n42\n"str"\n{garbled\n${good("2026-11-11T02:00:00Z")}`,
    );
    expect(importStatuslineInbox(l, p)).toBe(2);
    expect(importStatuslineInbox(l, p)).toBe(0);
    expect(l.getOffset(p)?.offset).toBe(readFileSync(p).length);
  });
  test("shrunk file restarts from 0", () => {
    const l = newLedger();
    const p = tmpFile();
    writeFileSync(p, good("2026-11-11T01:00:00Z") + good("2026-11-11T02:00:00Z"));
    expect(importStatuslineInbox(l, p)).toBe(2);
    writeFileSync(p, good("2026-11-11T03:00:00Z"));
    expect(importStatuslineInbox(l, p)).toBe(1);
  });
});
