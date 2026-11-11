import { readFileSync } from "node:fs";
import { extname } from "node:path";

export type Category = "spawn" | "agent-sdk" | "api-sdk";
export type Kind = "code" | "config" | "docs" | "test";
export type Site = {
  file: string;
  line: number;
  pattern: string;
  covered: boolean;
  category: Category;
  kind: Kind;
};

export type AuditOptions = { skip?: string[] };

const CODE = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".py", ".sh", ".bash", ".zsh", ""]);
const CONFIG = new Set([".json", ".yaml", ".yml", ".toml", ".plist"]);

const EXCLUDE_GLOBS = [
  "node_modules",
  ".git",
  ".venv",
  ".superpowers",
  ".worktrees",
  "dist",
  "build",
  "file-history",
  "todos",
  "shell-snapshots",
  "session-env",
  "backups",
  "**/plugins/cache",
  "**/docs/postmortems/evidence",
  "*.jsonl",
  "*.lock",
  "pnpm-lock.yaml",
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
];

const RG_PATTERN = [
  String.raw`claude(\.exe)?\s+(-p\b|--print\b|--output-format\b)`,
  String.raw`--output-format`,
  String.raw`['"](-p|--print)['"]`,
  "claude-agent-sdk",
  "claude_agent_sdk",
  "claude-code/sdk",
  "@anthropic-ai/claude-code",
  String.raw`messages\.create`,
  String.raw`new Anthropic\(`,
  "@anthropic-ai/sdk",
  String.raw`anthropic\.(Async)?Anthropic\(`,
  String.raw`api\.anthropic\.com`,
].join("|");

const CLAUDE_CMD = /claude(\.exe)?\s+(-p\b|--print\b|--output-format\b)/;
const ARGV_FLAG = /['"](-p|--print)['"]|--output-format/;
const SDK_LINE = /(claude-agent-sdk|claude_agent_sdk|claude-code\/sdk|@anthropic-ai\/claude-code)/;
const IMPORT_LINE = /\bimport\b|\brequire\(|\bfrom\s+['"]?(@anthropic|claude)/;
const MINIFIED_LINE = 1000;
const API_LINE =
  /api\.anthropic\.com|messages\.create|new Anthropic\(|@anthropic-ai\/sdk|anthropic\.(Async)?Anthropic\(/;
const CLAUDE_BIN = /['"`]claude['"`]/;

const TEST_PATH = /(\.test\.|\.spec\.|\/tests?\/|\/__tests__\/|\/fixtures?\/)/;

function kindOf(file: string): Kind | null {
  const ext = extname(file).toLowerCase();
  if (TEST_PATH.test(file) && (CODE.has(ext) || CONFIG.has(ext))) return "test";
  if (CODE.has(ext)) return "code";
  if (CONFIG.has(ext)) return "config";
  if (ext === ".md" || ext === ".mdx") return "docs";
  return null;
}

function classify(
  text: string,
  hasClaudeBin: boolean,
): { category: Category; pattern: string } | null {
  const cmd = CLAUDE_CMD.exec(text);
  if (cmd) return { category: "spawn", pattern: cmd[0].replace(/\s+/g, " ") };
  if (SDK_LINE.test(text) && IMPORT_LINE.test(text)) {
    return { category: "agent-sdk", pattern: SDK_LINE.exec(text)?.[1] ?? "agent-sdk" };
  }
  if (API_LINE.test(text))
    return { category: "api-sdk", pattern: API_LINE.exec(text)?.[0] ?? "api" };
  const flag = ARGV_FLAG.exec(text);
  if (flag && hasClaudeBin) return { category: "spawn", pattern: `argv ${flag[0]}` };
  return null;
}

type RgMatch = {
  type: string;
  data: { path: { text: string }; line_number: number; lines: { text?: string } };
};

export function findSpawnSites(roots: string[], opts: AuditOptions = {}): Site[] {
  const args = ["rg", "--json", "--hidden", "--max-filesize", "2M", "-e", RG_PATTERN];
  for (const g of EXCLUDE_GLOBS) args.push("-g", `!${g}`);
  args.push("--", ...roots);
  const proc = Bun.spawnSync(args, { stdout: "pipe", stderr: "ignore" });
  const out = proc.stdout.toString();

  const fileInfo = new Map<string, { covered: boolean; hasClaudeBin: boolean } | null>();
  const info = (file: string) => {
    if (!fileInfo.has(file)) {
      try {
        const body = readFileSync(file, "utf8");
        fileInfo.set(file, {
          covered: body.includes("ql-record"),
          hasClaudeBin: CLAUDE_BIN.test(body),
        });
      } catch {
        fileInfo.set(file, null);
      }
    }
    return fileInfo.get(file) ?? null;
  };

  const sites: Site[] = [];
  for (const raw of out.split("\n")) {
    if (!raw) continue;
    let ev: RgMatch;
    try {
      ev = JSON.parse(raw) as RgMatch;
    } catch {
      continue;
    }
    if (ev.type !== "match") continue;
    const file = ev.data.path.text;
    if (opts.skip?.some((p) => file.startsWith(p))) continue;
    const kind = kindOf(file);
    const fi = info(file);
    if (!kind || !fi) continue;
    const text = ev.data.lines.text ?? "";
    if (text.length > MINIFIED_LINE) continue;
    const hit = classify(text, fi.hasClaudeBin);
    if (!hit || (hit.category !== "spawn" && kind !== "code")) continue;
    sites.push({ file, line: ev.data.line_number, covered: fi.covered, kind, ...hit });
  }
  return sites;
}
