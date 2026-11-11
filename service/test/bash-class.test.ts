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
])("bashClass(%p) === %p", (cmd, want) => {
  expect(bashClass(cmd)).toBe(want);
});
