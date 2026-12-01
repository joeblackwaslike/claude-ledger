import { describe, expect, test } from "bun:test";
import {
  FETCH_TIMEOUT_MS,
  fetchUsage,
  KEYCHAIN_TIMEOUT_MS,
  type Run,
  readAccessToken,
} from "../src/quota";
import max from "./fixtures/usage-max.json";
import ultra from "./fixtures/usage-ultra.json";

const SECRET = "t1";

const fakeRun =
  (exitCode: number | null, stdout: string, timedOut = false): Run =>
  () => ({ exitCode, stdout, timedOut });

const jsonFetch = (body: unknown, status = 200) =>
  (async () => Response.json(body, { status })) as unknown as typeof fetch;

const statusFetch = (status: number, headers: Record<string, string> = {}) =>
  (async () => new Response("", { status, headers })) as unknown as typeof fetch;

describe("readAccessToken", () => {
  test("returns the subscription type as the plan", () => {
    const out = `{"claudeAiOauth":{"accessToken":"${SECRET}","subscriptionType":"max"}}`;
    expect(readAccessToken(fakeRun(0, out))).toEqual({ ok: true, token: SECRET, plan: "max" });
  });

  test("a non-string subscription type gives a null plan", () => {
    const out = `{"claudeAiOauth":{"accessToken":"${SECRET}","subscriptionType":7}}`;
    expect(readAccessToken(fakeRun(0, out))).toEqual({ ok: true, token: SECRET, plan: null });
  });

  test("reads the access token from the Claude Code item", () => {
    let seen: string[] = [];
    const run: Run = (cmd) => {
      seen = cmd;
      return {
        exitCode: 0,
        stdout: `{"claudeAiOauth":{"accessToken":"${SECRET}"}}`,
        timedOut: false,
      };
    };
    const result = readAccessToken(run);
    expect(result).toEqual({ ok: true, token: SECRET, plan: null });
    expect(seen).toEqual([
      "/usr/bin/security",
      "find-generic-password",
      "-s",
      "Claude Code-credentials",
      "-w",
    ]);
  });

  test("exit 44 means no credentials", () => {
    const result = readAccessToken(fakeRun(44, ""));
    expect(result).toEqual({ ok: false, state: "no-credentials" });
  });

  test("a null exit code without a timeout is security exit unknown", () => {
    const result = readAccessToken(fakeRun(null, ""));
    expect(result).toEqual({ ok: false, state: "unavailable", reason: "security exit unknown" });
  });

  test("the default runner is given the 5 second keychain timeout", () => {
    const calls: number[] = [];
    readAccessToken((_cmd, timeoutMs) => {
      calls.push(timeoutMs);
      return { exitCode: 44, stdout: "", timedOut: false };
    });
    expect(calls).toEqual([5000]);
    expect(KEYCHAIN_TIMEOUT_MS).toBe(5000);
  });

  test("any other exit is unavailable with the exit code", () => {
    const result = readAccessToken(fakeRun(51, `secret ${SECRET}`));
    expect(result).toEqual({ ok: false, state: "unavailable", reason: "security exit 51" });
  });

  test("a timed-out read is unavailable", () => {
    const result = readAccessToken(fakeRun(null, "", true));
    expect(result).toEqual({ ok: false, state: "unavailable", reason: "keychain read timed out" });
  });

  test("malformed JSON or missing token is unavailable", () => {
    for (const out of [
      "not json",
      "{}",
      '{"claudeAiOauth":{}}',
      '{"claudeAiOauth":{"accessToken":""}}',
    ]) {
      const result = readAccessToken(fakeRun(0, out));
      expect(result).toEqual({ ok: false, state: "unavailable", reason: "credentials unreadable" });
    }
  });
});

describe("fetchUsage", () => {
  test("parses the Max response", async () => {
    const result = await fetchUsage(SECRET, jsonFetch(max));
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.fiveHour?.usedPct).toBe(11);
    expect(result.weekly.usedPct).toBe(21);
    expect(result.weekly.resetsAt).toBe((Date.parse("2026-12-01T19:00:00.395+00:00") / 1000) | 0);
  });

  test("Ultra has no five-hour window", async () => {
    const result = await fetchUsage(SECRET, jsonFetch(ultra));
    expect(result).toMatchObject({ kind: "ok", fiveHour: null });
  });

  test("401 is expired", async () => {
    const result = await fetchUsage(SECRET, statusFetch(401));
    expect(result).toEqual({ kind: "expired" });
  });

  test("429 carries Retry-After", async () => {
    const withHeader = await fetchUsage(SECRET, statusFetch(429, { "retry-after": "120" }));
    expect(withHeader).toEqual({ kind: "rate-limited", retryAfterS: 120 });
    const without = await fetchUsage(SECRET, statusFetch(429));
    expect(without).toEqual({ kind: "rate-limited", retryAfterS: null });
  });

  test("other HTTP errors and network errors are unavailable", async () => {
    const http = await fetchUsage(SECRET, statusFetch(500));
    expect(http).toEqual({ kind: "unavailable", reason: "HTTP 500" });
    const net = await fetchUsage(SECRET, (async () => {
      throw new TypeError(`fetch failed for ${SECRET}`);
    }) as unknown as typeof fetch);
    expect(net).toEqual({ kind: "unavailable", reason: "network error" });
  });

  test("sends only the documented request", async () => {
    let url = "";
    let init: RequestInit | undefined;
    const f = (async (u: string, i?: RequestInit) => {
      url = u;
      init = i;
      return Response.json(max);
    }) as unknown as typeof fetch;
    await fetchUsage(SECRET, f);
    expect(url).toBe("https://api.anthropic.com/api/oauth/usage");
    expect(init?.method).toBe("GET");
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${SECRET}`,
      "anthropic-beta": "oauth-2025-04-20",
    });
    expect(init?.body).toBeUndefined();
  });

  test("unparseable bodies and invalid windows are an unexpected response", async () => {
    const garbled = (async () =>
      new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    expect(await fetchUsage(SECRET, garbled)).toEqual({
      kind: "unavailable",
      reason: "unexpected response",
    });
    const bad = [
      { seven_day: { resets_at: "2026-12-01T19:00:00+00:00" } },
      { seven_day: { utilization: "21", resets_at: "2026-12-01T19:00:00+00:00" } },
      { seven_day: { utilization: 21 } },
      { seven_day: { utilization: 21, resets_at: "garbage" } },
      {
        five_hour: { utilization: 1 },
        seven_day: { utilization: 21, resets_at: "2026-12-01T19:00:00+00:00" },
      },
    ];
    for (const body of bad)
      expect(await fetchUsage(SECRET, jsonFetch(body))).toEqual({
        kind: "unavailable",
        reason: "unexpected response",
      });
  });

  test("Retry-After that is empty, non-numeric or not positive is null", async () => {
    for (const v of ["", "soon", "0", "-5"])
      expect(await fetchUsage(SECRET, statusFetch(429, { "retry-after": v }))).toEqual({
        kind: "rate-limited",
        retryAfterS: null,
      });
  });

  test("passes an abort signal to fetch", async () => {
    let signal: AbortSignal | null | undefined;
    const f = (async (_u: string, i?: RequestInit) => {
      signal = i?.signal;
      return Response.json(max);
    }) as unknown as typeof fetch;
    await fetchUsage(SECRET, f);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(FETCH_TIMEOUT_MS).toBe(20000);
  });

  test("never puts the token in a result or reason", async () => {
    const outcomes: unknown[] = [
      readAccessToken(fakeRun(51, `secret ${SECRET}`)),
      readAccessToken(fakeRun(0, `not json ${SECRET}`)),
      await fetchUsage(SECRET, statusFetch(401)),
      await fetchUsage(SECRET, statusFetch(429, { "retry-after": "9" })),
      await fetchUsage(SECRET, statusFetch(500)),
      await fetchUsage(SECRET, (async () => {
        throw new TypeError(`fetch failed for ${SECRET}`);
      }) as unknown as typeof fetch),
      await fetchUsage(
        SECRET,
        (async () => new Response(`bad ${SECRET}`)) as unknown as typeof fetch,
      ),
    ];
    for (const r of outcomes) expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});
