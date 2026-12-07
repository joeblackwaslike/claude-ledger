import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..");

test("the bundled privacy page matches the root copy", () => {
  const rootCopy = readFileSync(join(root, "PRIVACY.md"), "utf8");
  const bundled = readFileSync(join(root, "src/app/Resources/PRIVACY.md"), "utf8");
  expect(bundled).toBe(rootCopy);
});
