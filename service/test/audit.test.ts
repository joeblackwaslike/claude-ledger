import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findSpawnSites } from "../src/audit";

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "ql-audit-"));
  for (const [rel, body] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  return root;
}

const byName = (sites: ReturnType<typeof findSpawnSites>, name: string) =>
  sites.filter((s) => s.file.endsWith(name));

test("classifies covered, uncovered, sdk, argv, docs; ignores node_modules", () => {
  const root = tree({
    "covered.sh":
      'out=$(claude -p "hi" --output-format json)\nbun ql-record.ts --source spawn:x <<<"$out"\n',
    "print.sh": 'claude --print "hi"\n',
    "sdk.ts": 'import { query } from "@anthropic-ai/claude-agent-sdk";\nquery({ prompt: "x" });\n',
    "argv.ts": 'const p = Bun.spawn(["claude", "-p", "x"]);\n',
    "api.ts": "const c = new Anthropic();\n",
    "notes.md": "run `claude -p` to try it\n",
    "node_modules/dep/index.js": 'exec("claude -p x")\n',
  });
  const sites = findSpawnSites([root]);

  expect(byName(sites, "covered.sh")).toMatchObject([
    { line: 1, covered: true, category: "spawn" },
  ]);
  expect(byName(sites, "print.sh")).toMatchObject([{ line: 1, covered: false, category: "spawn" }]);
  expect(byName(sites, "sdk.ts")[0]).toMatchObject({
    line: 1,
    covered: false,
    category: "agent-sdk",
  });
  expect(byName(sites, "argv.ts")).toMatchObject([{ line: 1, category: "spawn", kind: "code" }]);
  expect(byName(sites, "api.ts")).toMatchObject([{ category: "api-sdk" }]);
  expect(byName(sites, "notes.md")).toMatchObject([{ kind: "docs" }]);
  expect(sites.some((s) => s.file.includes("node_modules"))).toBe(false);
});
