import { expect, test } from "bun:test";
import type { execFileSync } from "node:child_process";
import { makeSecurityExec, readToken } from "../src/token";

test("the keychain read is bounded by a timeout", () => {
  let seen: unknown;
  const run = ((_c: string, _a: string[], o: unknown) => {
    seen = o;
    return "tok";
  }) as unknown as typeof execFileSync;
  expect(makeSecurityExec(run)("security", [])).toBe("tok");
  expect(seen).toMatchObject({ timeout: 5000 });
});

test("a timed-out keychain read falls back to the env token, else null", () => {
  const hang = () => {
    throw Object.assign(new Error("spawnSync security ETIMEDOUT"), { code: "ETIMEDOUT" });
  };
  expect(readToken(hang, {})).toBeNull();
  expect(readToken(hang, { CLAUDE_OAUTH_TOKEN: " env " })).toBe("env");
});
