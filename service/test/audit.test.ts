import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { discoverRoots, findSpawnSites, isExcluded } from "../src/audit";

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

test("multi-line argv without a quoted claude literal counts when file mentions claude", () => {
  const root = tree({
    "ProcessArgs.ts": [
      "// builds CLI args for the Claude session",
      "export function buildArgs(): string[] {",
      "  const args: string[] = [",
      "    '--print',",
      "    '--output-format',",
      "    'stream-json',",
      "  ];",
      "  return args;",
      "}",
      "",
    ].join("\n"),
    "unrelated.ts": "const a = ['--print'];\n",
  });
  const sites = findSpawnSites([root]);
  expect(byName(sites, "ProcessArgs.ts")).toMatchObject([
    { line: 4, category: "spawn" },
    { line: 5, category: "spawn" },
  ]);
  expect(byName(sites, "unrelated.ts")).toEqual([]);
});

test("settings, credentials, env and key files are excluded and never matched", () => {
  const root = tree({
    "settings.json": '{"hook":"claude -p x"}\n',
    "settings.local.json": '{"hook":"claude -p x"}\n',
    "settings.json.bak.1": "claude -p x\n",
    ".env": "X=claude -p x\n",
    "id.pem": "claude -p x\n",
    ".claude/quota-ledger/inbox.jsonl": "claude -p x\n",
    ".claude/quota-ledger/note.sh": "claude -p x\n",
    "ok.sh": "claude -p x\n",
  });
  const sites = findSpawnSites([root]);
  expect(sites.map((s) => s.file.split("/").pop())).toEqual(["ok.sh"]);
  for (const f of [
    "settings.json",
    "x/settings.local.json",
    "a/remote-settings.json",
    ".credentials.json",
    ".env.local",
    "k.pem",
    "k.key",
    "/h/.claude/quota-ledger/x.sh",
  ]) {
    expect(isExcluded(f)).toBe(true);
  }
  expect(isExcluded("/h/ops/quota-ledger/src/a.ts")).toBe(false);
});

test("comment mentions neither count, nor cover; comment lines are tallied", () => {
  const root = tree({
    "mention.sh": "# pipe through ql-record.ts someday\n# claude -p is used below\nclaude -p x\n",
    "only-comment.ts": "// run claude -p manually\n/* claude --print */\n * claude -p\n",
  });
  const stats = { commentLines: 0 };
  const sites = findSpawnSites([root], { stats });
  expect(byName(sites, "mention.sh")).toMatchObject([{ line: 3, covered: false }]);
  expect(byName(sites, "only-comment.ts")).toEqual([]);
  expect(stats.commentLines).toBe(4);
});

test("scenarios, data and fixtures paths are classified as test noise", () => {
  const root = tree({
    "evals/scenarios/TC-1/scenario.json": '{"cmd":"claude -p x"}\n',
    "data/lessons.json": '{"t":"claude -p x"}\n',
    "fixtures/a.sh": "claude -p x\n",
  });
  const sites = findSpawnSites([root]);
  expect(sites.map((s) => s.kind)).toEqual(["test", "test", "test"]);
});

test("query( calls are flagged only in files importing the Agent SDK", () => {
  const root = tree({
    "sdk.ts":
      'import { query } from "@anthropic-ai/claude-agent-sdk";\nconst r = query({});\ndb.query("x");\n',
    "db.ts": "const r = query(sql);\n",
  });
  const sites = findSpawnSites([root]);
  expect(byName(sites, "sdk.ts").map((s) => [s.line, s.pattern])).toEqual([
    [1, "claude-agent-sdk"],
    [2, "query("],
  ]);
  expect(byName(sites, "db.ts")).toEqual([]);
});

test("skip option drops files under the given prefixes", () => {
  const root = tree({ "a/x.sh": "claude -p x\n", "b/y.sh": "claude -p x\n" });
  const sites = findSpawnSites([root], { skip: [join(root, "a")] });
  expect(sites.map((s) => s.file.split("/").pop())).toEqual(["y.sh"]);
});

test("ps -p and lsof -p argv in a file that mentions claude are not spawn sites", () => {
  const root = tree({
    "pid.ts": "// claude helper\nconst r = spawnSync('ps', ['-p', String(pid)]);\n",
  });
  expect(findSpawnSites([root])).toEqual([]);
});

test("discoverRoots finds direct, nested and plain roots", () => {
  const base = tree({
    "direct/.git/HEAD": "x",
    "nested/inner/.git/HEAD": "x",
    "nested/other/.git/HEAD": "x",
    "nested/readme.txt": "x",
    "plain/a.sh": "claude -p x\n",
  });
  const roots = discoverRoots(base)
    .map((r) => r.slice(base.length + 1))
    .sort();
  expect(roots).toEqual(["direct", "nested/inner", "nested/other", "plain"]);
});

test("remote-settings synced-at and settings backups are excluded", () => {
  expect(isExcluded("/h/.claude/remote-settings.json.synced-at")).toBe(true);
  expect(isExcluded("/h/.claude/settings.json.bak-1")).toBe(true);
  expect(isExcluded("/h/proj/src/settings.ts")).toBe(false);
});

test("src/data stays code while lessons data and scenarios are noise", () => {
  const root = tree({
    "app/src/data/foo.ts": "spawn('claude', ['-p', 'x']);\n",
    "lessons-learned/data/x.json": '{"t":"claude -p x"}\n',
  });
  const kinds = Object.fromEntries(
    findSpawnSites([root]).map((s) => [s.file.split("/").slice(-3).join("/"), s.kind]),
  );
  expect(kinds["src/data/foo.ts"]).toBe("code");
  expect(kinds["learned/data/x.json"] ?? kinds["lessons-learned/data/x.json"]).toBe("test");
});

test("status: transcript-writing spawns are covered by transcript, only no-persistence ones need ql-record", () => {
  const root = tree({
    "plain.sh": 'claude -p "hi"\n',
    "nopersist.sh": 'claude -p "hi" --no-session-persistence\n',
    "nopersist-ql.sh":
      'claude -p "hi" --no-session-persistence --output-format json\nbun ql-record.ts\n',
    "sdk.ts": 'import { query } from "@anthropic-ai/claude-agent-sdk";\nquery({ prompt: "x" });\n',
    "sdk-off.ts":
      'import { query } from "@anthropic-ai/claude-agent-sdk";\nquery({ prompt: "x", options: { persistSession: false } });\n',
    "api.ts": "const c = new Anthropic();\n",
  });
  const sites = findSpawnSites([root]);
  const st = (n: string) => byName(sites, n)[0]?.status;
  expect(st("plain.sh")).toBe("transcript");
  expect(st("nopersist.sh")).toBe("uncovered");
  expect(st("nopersist-ql.sh")).toBe("ql-record");
  expect(st("sdk.ts")).toBe("transcript");
  expect(st("sdk-off.ts")).toBe("uncovered");
  expect(st("api.ts")).toBe("uncovered");
});

test("observedTranscript overrides the no-persistence flag", () => {
  const root = tree({ "obs.sh": 'claude -p "hi" --no-session-persistence\n' });
  const [site] = findSpawnSites([root], { observedTranscript: ["obs.sh"] });
  expect(site?.status).toBe("transcript");
});
