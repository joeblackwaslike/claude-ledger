import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type AuditStats, discoverRoots, findSpawnSites, type Site, type Status } from "../src/audit";

const HOME = homedir();
const GITHUB = join(HOME, "github", "joeblackwaslike");
const WORKTREE = resolve(import.meta.dir, "..", "..", "..");

function defaultRoots(): string[] {
  const repos = discoverRoots(GITHUB);
  return [WORKTREE, join(HOME, ".claude"), ...repos.filter((r) => !WORKTREE.startsWith(`${r}/`))];
}

export function show(p: string, home = HOME, worktree = WORKTREE): string {
  const stable = p.startsWith(`${worktree}/`)
    ? `${worktree.replace(/\/\.worktrees\/[^/]+$/, "")}${p.slice(worktree.length)}`
    : p;
  return stable.startsWith(home) ? `~${stable.slice(home.length)}` : stable;
}

function repoOf(file: string): string {
  if (file.startsWith(`${WORKTREE}/`)) return "agent-harness";
  if (file.startsWith(`${GITHUB}/`)) return file.slice(GITHUB.length + 1).split("/")[0] ?? file;
  if (file.startsWith(join(HOME, ".claude"))) return "~/.claude";
  return "other";
}

function envelope(file: string, category: Site["category"]): string {
  if (category === "agent-sdk") return "sdk result message";
  try {
    return /--output-format[\s"',=]+(stream-)?json/.test(readFileSync(file, "utf8")) ? "json" : "no json flag";
  } catch {
    return "?";
  }
}

const STATUS_LABEL: Record<Status, string> = {
  "ql-record": "covered (ql-record)",
  transcript: "covered by transcript",
  uncovered: "uncovered",
};

function table(sites: Site[], withStatus = true): string[] {
  const head = withStatus ? "| file | lines | pattern | envelope | status |" : "| file | lines | pattern |";
  const rows = [head, withStatus ? "|---|---|---|---|---|" : "|---|---|---|"];
  for (const [file, list] of groupBy(sites, (s) => s.file)) {
    const lines = list.map((s) => s.line).join(", ");
    const patterns = [...new Set(list.map((s) => `\`${s.pattern}\``))].join(" ");
    rows.push(`| \`${show(file)}\` | ${lines} | ${patterns}${withStatus ? ` | ${envelope(file, list[0]?.category ?? "spawn")} | ${STATUS_LABEL[list[0]?.status ?? "uncovered"]}` : ""} |`);
  }
  return rows;
}

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const i of items) m.set(key(i), [...(m.get(key(i)) ?? []), i]);
  return new Map([...m].sort(([a], [b]) => a.localeCompare(b)));
}

export function render(roots: string[], sites: Site[], stats: AuditStats = { commentLines: 0 }): string {
  const sorted = [...sites].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const live = sorted.filter((s) => s.kind === "code" || s.kind === "config");
  const real = live.filter((s) => s.category !== "api-sdk");
  const api = live.filter((s) => s.category === "api-sdk");
  const docs = sorted.filter((s) => s.kind === "docs");
  const tests = sorted.filter((s) => s.kind === "test");
  const files = new Set(real.map((s) => s.file));
  const filesOf = (st: Status) => new Set(real.filter((s) => s.status === st).map((s) => s.file));
  const linesOf = (st: Status) => real.filter((s) => s.status === st).length;
  const out: string[] = [
    "# Quota ledger spawn-site audit",
    "",
    `Roots searched: ${roots.length} (agent-harness, \`~/.claude\`, ${roots.length - 2} repos under \`~/github/joeblackwaslike\`).`,
    "",
    `Code/config spawn sites: ${real.length} lines in ${files.size} files (covered by ql-record: ${linesOf("ql-record")} lines in ${filesOf("ql-record").size} files; covered by transcript: ${linesOf("transcript")} lines in ${filesOf("transcript").size} files; uncovered, meaning no transcript and no ql-record: ${linesOf("uncovered")} lines in ${filesOf("uncovered").size} files). Docs hits: ${docs.length}. Test-file hits: ${tests.length}. api-sdk sites: ${api.length}. Comment-only lines dropped: ${stats.commentLines}.`,
    "",
    "A site is covered by ql-record when its file references `ql-record`. Otherwise it is covered by transcript (the run writes a normal Claude Code transcript that the ingester reads) unless the file passes `--no-session-persistence` or `persistSession: false`, in which case it is uncovered and needs ql-record. Skipped under `~/.claude`: `projects/`, `plugins/marketplaces/` (third-party checkouts; the same code is audited in its own repo), `skills/.trash`, `skills/synced`. Lines over 1000 characters (minified bundles) are ignored. Settings, credentials, `.env*`, `*.pem`, `*.key` files and `~/.claude/quota-ledger/` are never searched or read. Comment-only lines are dropped, and `ql-record` only counts as coverage on a non-comment line. Paths under `scenarios/`, `data/`, `fixtures/` and test files are counted as test noise.",
    "",
  ];
  for (const [repo, list] of groupBy(real, (s) => repoOf(s.file))) {
    out.push(`## ${repo}`, "", ...table(list), "");
  }
  out.push("## api-sdk (may use subscription OAuth token?)", "", "Coverage is not claimed for these.", "");
  out.push(...(api.length ? table(api, false) : ["(none)"]), "");
  const counts = [...groupBy(docs, (s) => repoOf(s.file))].map(([r, l]) => `- ${r}: ${l.length}`);
  const testCounts = [...groupBy(tests, (s) => repoOf(s.file))].map(([r, l]) => `- ${r}: ${l.length}`);
  out.push("<details><summary>Docs hits (markdown that mentions a command)</summary>", "", ...counts, "", "</details>", "");
  out.push("<details><summary>Test and fixture file hits</summary>", "", ...testCounts, "", "</details>", "");
  return out.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const roots = args.length ? args.map((a) => resolve(a)) : defaultRoots();
  const claude = join(HOME, ".claude");
  const own = ["src/audit.ts", "test/audit.test.ts", "bin/audit-spawns.ts"].map((f) => join(WORKTREE, "ops", "quota-ledger", f));
  const skip = [...own, join(claude, "quota-ledger"), ...["projects", "plugins/marketplaces", "skills/.trash", "skills/synced"].map((d) => join(claude, d))];
  const stats = { commentLines: 0 };
  const observedTranscript = [
    "claude-mem/src/services/worker/ClaudeProvider.ts",
    "cc-recall/src/record/synthesizer.ts",
  ];
  const sites = findSpawnSites(roots, { skip, stats, observedTranscript });
  console.log(render(roots, sites, stats));
}
