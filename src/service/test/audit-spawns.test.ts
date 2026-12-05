import { expect, test } from "bun:test";
import { show } from "../bin/audit-spawns";

test("worktree paths are reported against the main checkout, home-relative", () => {
  const wt = "/Users/joe/github/joeblackwaslike/agent-harness/.worktrees/quota-ledger";
  expect(show(`${wt}/ops/x.ts`, "/Users/joe", wt)).toBe(
    "~/github/joeblackwaslike/agent-harness/ops/x.ts",
  );
  expect(show("/Users/joe/.claude/hooks/a.sh", "/Users/joe", wt)).toBe("~/.claude/hooks/a.sh");
  expect(show("/opt/x", "/Users/joe", wt)).toBe("/opt/x");
});
