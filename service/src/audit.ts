import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

export type Category = "spawn" | "agent-sdk" | "api-sdk";
export type Kind = "code" | "config" | "docs" | "test";
export type Status = "ql-record" | "transcript" | "uncovered";
export type Site = {
  file: string;
  line: number;
  pattern: string;
  covered: boolean;
  status: Status;
  category: Category;
  kind: Kind;
};

export type AuditStats = { commentLines: number };
export type AuditOptions = { skip?: string[]; stats?: AuditStats; observedTranscript?: string[] };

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
  "settings*.json",
  "*settings.json*",
  "remote-settings*",
  ".credentials*",
  ".env*",
  "*.pem",
  "*.key",
  "**/.claude/quota-ledger",
];

const SENSITIVE_PATH =
  /(^|\/)(settings[^/]*\.json|[^/]*settings\.json[^/]*|remote-settings[^/]*|\.credentials[^/]*|\.env[^/]*|[^/]*\.pem|[^/]*\.key)$|\/\.claude\/[^/]*settings[^/]*$|\/\.claude\/quota-ledger\//;

export const isExcluded = (file: string): boolean => SENSITIVE_PATH.test(file);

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
  String.raw`\bquery\s*\(`,
].join("|");

const CLAUDE_CMD = /claude(\.exe)?\s+(-p\b|--print\b|--output-format\b)/;
const ARGV_FLAG = /['"](-p|--print)['"]|--output-format/;
const SDK_LINE = /(claude-agent-sdk|claude_agent_sdk|claude-code\/sdk|@anthropic-ai\/claude-code)/;
const IMPORT_LINE = /\bimport\b|\brequire\(|\bfrom\s+['"]?(@anthropic|claude)/;
const MINIFIED_LINE = 1000;
const API_LINE =
  /api\.anthropic\.com|messages\.create|new Anthropic\(|@anthropic-ai\/sdk|anthropic\.(Async)?Anthropic\(/;
const PROCESS_TOOL = /['"](ps|lsof|pgrep|pkill)['"]|\b(ps|lsof|pgrep)\s+(-\w+\s+)*-p\b/;
const CLAUDE_HINT = /claude/i;
const SDK_FILE = /(claude-agent-sdk|claude_agent_sdk|claude-code\/sdk)/;
const NO_PERSISTENCE = /--no-session-persistence|persistSession['"]?\s*[:=]\s*(false|False)/;
const QUERY_CALL = /(^|[^.\w])query\s*\(/;
const COMMENT_LINE = /^\s*(\/\/|#(?!!)|\*|\/\*|<!--)/;
const isComment = (line: string) => COMMENT_LINE.test(line);

const TEST_PATH = /(\.test\.|\.spec\.|\/tests?\/|\/__tests__\/|\/fixtures?\/|\/scenarios?\/)/;
const DATA_PATH = /\/(scenarios?|data)\//;

function kindOf(file: string): Kind | null {
  const ext = extname(file).toLowerCase();
  const noisy = TEST_PATH.test(file) || (DATA_PATH.test(file) && !file.includes("/src/"));
  if (noisy && (CODE.has(ext) || CONFIG.has(ext))) return "test";
  if (CODE.has(ext)) return "code";
  if (CONFIG.has(ext)) return "config";
  if (ext === ".md" || ext === ".mdx") return "docs";
  return null;
}

function classify(
  text: string,
  hasClaudeHint: boolean,
  importsSdk: boolean,
): { category: Category; pattern: string } | null {
  const cmd = CLAUDE_CMD.exec(text);
  if (cmd) return { category: "spawn", pattern: cmd[0].replace(/\s+/g, " ") };
  if (SDK_LINE.test(text) && IMPORT_LINE.test(text)) {
    return { category: "agent-sdk", pattern: SDK_LINE.exec(text)?.[1] ?? "agent-sdk" };
  }
  if (API_LINE.test(text))
    return { category: "api-sdk", pattern: API_LINE.exec(text)?.[0] ?? "api" };
  const flag = ARGV_FLAG.exec(text);
  if (flag && hasClaudeHint && !PROCESS_TOOL.test(text))
    return { category: "spawn", pattern: `argv ${flag[0]}` };
  if (importsSdk && QUERY_CALL.test(text)) return { category: "agent-sdk", pattern: "query(" };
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

  const fileInfo = new Map<
    string,
    { covered: boolean; noPersistence: boolean; hasClaudeHint: boolean; importsSdk: boolean } | null
  >();
  const info = (file: string) => {
    if (!fileInfo.has(file)) {
      try {
        const lines = readFileSync(file, "utf8").split("\n");
        const code = lines.filter((l) => !isComment(l));
        fileInfo.set(file, {
          covered: code.some((l) => l.includes("ql-record")),
          noPersistence: code.some((l) => NO_PERSISTENCE.test(l)),
          hasClaudeHint: lines.some((l) => CLAUDE_HINT.test(l)),
          importsSdk: code.some((l) => SDK_FILE.test(l) && IMPORT_LINE.test(l)),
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
    if (isExcluded(file) || opts.skip?.some((p) => file.startsWith(p))) continue;
    const kind = kindOf(file);
    const fi = info(file);
    if (!kind || !fi) continue;
    const text = ev.data.lines.text ?? "";
    if (text.length > MINIFIED_LINE) continue;
    if (kind !== "docs" && isComment(text)) {
      if (opts.stats) opts.stats.commentLines++;
      continue;
    }
    const hit = classify(text, fi.hasClaudeHint, fi.importsSdk);
    if (!hit || (hit.category !== "spawn" && kind !== "code")) continue;
    const status: Status = fi.covered
      ? "ql-record"
      : hit.category !== "api-sdk" &&
          (!fi.noPersistence || opts.observedTranscript?.some((p) => file.endsWith(p)))
        ? "transcript"
        : "uncovered";
    sites.push({ file, line: ev.data.line_number, covered: fi.covered, status, kind, ...hit });
  }
  return sites;
}

const subdirs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== "node_modules")
    .map((d) => join(dir, d.name));

export function discoverRoots(base: string): string[] {
  const roots: string[] = [];
  for (const child of subdirs(base)) {
    if (existsSync(join(child, ".git"))) {
      roots.push(child);
      continue;
    }
    const nested = subdirs(child).filter((g) => existsSync(join(g, ".git")));
    roots.push(...(nested.length ? nested : [child]));
  }
  return roots;
}
