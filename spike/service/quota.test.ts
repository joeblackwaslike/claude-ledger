import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import max from "./fixtures/usage-max.json";
import ultra from "./fixtures/usage-ultra.json";
import { fetchQuota, quotaHandler, readAccessToken } from "./quota";
import { startSocketServer } from "./socket";

const fakeRun = (exitCode: number, stdout: string) => () => ({ exitCode, stdout });
const jsonFetch = (body: unknown, status = 200) => async () => Response.json(body, { status });

describe("readAccessToken", () => {
  test("returns null when security exits 44 (item not found)", () => {
    expect(readAccessToken(fakeRun(44, ""))).toBeNull();
  });

  test("extracts the access token from the credentials JSON", () => {
    const creds = JSON.stringify({ claudeAiOauth: { accessToken: "tok-123", refreshToken: "r" } });
    expect(readAccessToken(fakeRun(0, creds + "\n"))).toBe("tok-123");
  });

  test("returns null on unparseable output", () => {
    expect(readAccessToken(fakeRun(0, "not json"))).toBeNull();
  });
});

describe("fetchQuota", () => {
  test("parses weekly and five-hour windows", async () => {
    const state = await fetchQuota("t", jsonFetch(max) as typeof fetch);
    expect(state).toEqual({
      state: "ok",
      fiveHour: { usedPct: max.five_hour.utilization, resetsAt: max.five_hour.resets_at },
      weekly: { usedPct: max.seven_day.utilization, resetsAt: max.seven_day.resets_at },
    });
  });

  test("five-hour window is null on Ultra", async () => {
    const state = await fetchQuota("t", jsonFetch(ultra) as typeof fetch);
    expect(state).toMatchObject({ state: "ok", fiveHour: null });
  });

  test("401 maps to expired with exactly one fetch call", async () => {
    let calls = 0;
    const f = (async () => {
      calls++;
      return new Response("", { status: 401 });
    }) as unknown as typeof fetch;
    expect(await fetchQuota("t", f)).toEqual({ state: "expired" });
    expect(calls).toBe(1);
  });

  test("network error maps to unavailable", async () => {
    const f = (async () => {
      throw new Error("boom");
    }) as unknown as typeof fetch;
    expect(await fetchQuota("t", f)).toEqual({ state: "unavailable", reason: "boom" });
  });

  test("sends the beta header and bearer token", async () => {
    let seen: Request | undefined;
    const f = (async (url: string, init: RequestInit) => {
      seen = new Request(url, init);
      return Response.json(max);
    }) as unknown as typeof fetch;
    await fetchQuota("tok-abc", f);
    expect(seen?.url).toBe("https://api.anthropic.com/api/oauth/usage");
    expect(seen?.headers.get("anthropic-beta")).toBe("oauth-2025-04-20");
    expect(seen?.headers.get("authorization")).toBe("Bearer tok-abc");
  });
});

describe("GET /quota", () => {
  const dirs: string[] = [];
  const stops: Array<() => void> = [];
  afterEach(() => {
    for (const s of stops.splice(0)) s();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  test("no-credentials when the token is null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ledger test "));
    dirs.push(dir);
    const server = await startSocketServer(dir, quotaHandler(() => null, jsonFetch(max) as typeof fetch));
    stops.push(server.stop);
    const res = await fetch("http://x/quota", { unix: server.path });
    expect(await res.json()).toEqual({ state: "no-credentials" });
  });

  test("never writes the token anywhere", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ledger test "));
    dirs.push(dir);
    const token = "FAKE-TOKEN-do-not-persist-8f3a";
    const server = await startSocketServer(dir, quotaHandler(() => token, jsonFetch(max) as typeof fetch));
    stops.push(server.stop);
    const res = await fetch("http://x/quota", { unix: server.path });
    expect((await res.json()).state).toBe("ok");
    const grep = Bun.spawnSync(["find", dir, "-type", "f", "-exec", "grep", "-l", token, "{}", "+"]);
    expect(grep.exitCode).toBe(0);
    expect(grep.stdout.toString()).toBe("");
  });
});
