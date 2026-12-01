import { describe, expect, test } from "bun:test";
import { fetchUsage, type Run, readAccessToken } from "../src/quota";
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

const results: unknown[] = [];

describe("readAccessToken", () => {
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
    expect(result).toEqual({ ok: true, token: SECRET });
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
    results.push(result);
  });

  test("any other exit is unavailable with the exit code", () => {
    const result = readAccessToken(fakeRun(51, `secret ${SECRET}`));
    expect(result).toEqual({ ok: false, state: "unavailable", reason: "security exit 51" });
    results.push(result);
  });

  test("a timed-out read is unavailable", () => {
    const result = readAccessToken(fakeRun(null, "", true));
    expect(result).toEqual({ ok: false, state: "unavailable", reason: "keychain read timed out" });
    results.push(result);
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
      results.push(result);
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
    results.push(result);
  });

  test("Ultra has no five-hour window", async () => {
    const result = await fetchUsage(SECRET, jsonFetch(ultra));
    expect(result).toMatchObject({ kind: "ok", fiveHour: null });
    results.push(result);
  });

  test("401 is expired", async () => {
    const result = await fetchUsage(SECRET, statusFetch(401));
    expect(result).toEqual({ kind: "expired" });
    results.push(result);
  });

  test("429 carries Retry-After", async () => {
    const withHeader = await fetchUsage(SECRET, statusFetch(429, { "retry-after": "120" }));
    expect(withHeader).toEqual({ kind: "rate-limited", retryAfterS: 120 });
    const without = await fetchUsage(SECRET, statusFetch(429));
    expect(without).toEqual({ kind: "rate-limited", retryAfterS: null });
    results.push(withHeader, without);
  });

  test("other HTTP errors and network errors are unavailable", async () => {
    const http = await fetchUsage(SECRET, statusFetch(500));
    expect(http).toEqual({ kind: "unavailable", reason: "HTTP 500" });
    const net = await fetchUsage(SECRET, (async () => {
      throw new TypeError(`fetch failed for ${SECRET}`);
    }) as unknown as typeof fetch);
    expect(net).toEqual({ kind: "unavailable", reason: "network error" });
    results.push(http, net);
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

  test("never puts the token in a result or reason", () => {
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) expect(JSON.stringify(r)).not.toContain(`"${SECRET}"`);
    for (const r of results) expect(JSON.stringify(r)).not.toContain(SECRET);
  });
});
