import { expect, test } from "bun:test";
import { bashClass } from "../src/bash-class";

test.each([
  ["git status", "git"],
  ["rg foo", "search"],
  ["bun test", "test"],
  ["cat x", "read"],
  ["weird", "other"],
  ["FOO=1 BAR=2 gh pr list", "gh"],
  ["cd /tmp && bd ready", "bd"],
  ["pnpm install", "install"],
  ["pnpm test", "test"],
  ["", "other"],
  ["bun run test", "test"],
  ["bunx vitest", "test"],
  ["pnpm dev", "build"],
  ["pnpm run build", "build"],
  ["uv run pytest", "test"],
  ["cargo test", "test"],
  ["cargo build", "build"],
  ["make test", "test"],
  ["make", "build"],
  ["npm ci", "install"],
  ["bun add zod", "install"],
  ['FOO="a b" git status', "git"],
  ['cd "/a b" && rg x', "search"],
  ["cd x; gh pr view", "gh"],
  ["time git log", "git"],
  ["sudo bd list", "bd"],
  ["env FOO=1 git diff", "git"],
  ["(git status)", "git"],
  ["/usr/bin/git status", "git"],
  ["git log | head", "git"],
  ["cat x | rg y", "read"],
])("bashClass(%p) === %p", (cmd, want) => {
  expect(bashClass(cmd)).toBe(want);
});
