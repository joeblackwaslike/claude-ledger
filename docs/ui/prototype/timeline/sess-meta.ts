import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const [ROOT, tlPath] = process.argv.slice(2);
const tl = JSON.parse(readFileSync(tlPath, "utf8"));
const sh = (cmd: string[]) => { const r = Bun.spawnSync(cmd, { stderr: "ignore" }); return r.exitCode === 0 ? r.stdout.toString().trim() : ""; };
const repoUrl = (root: string) => { const u = sh(["git", "-C", root, "remote", "get-url", "origin"]); const m = u.match(/github\.com[:/](.+?)(?:\.git)?$/); return m ? m[1] : ""; };
const rows = (f: string) => readFileSync(f, "utf8").split("\n").flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } });
const ROOT_DIRS = readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(ROOT, e.name));
const PD = (sid: string) => ROOT_DIRS.find((d) => { try { return readdirSync(d).some((f) => f.startsWith(sid) && f.endsWith(".jsonl")); } catch { return false; } }) ?? "";

for (const s of tl.sessions) {
  const projDir = PD(s.id), files = projDir ? readdirSync(projDir) : [];
  const main = files.find((f) => f.startsWith(s.id) && f.endsWith(".jsonl"));
  if (!main) continue;
  const ents = rows(join(projDir, main));
  const subDir = join(projDir, main.replace(/\.jsonl$/, ""), "subagents");
  const subs = existsSync(subDir) ? readdirSync(subDir).filter((f) => f.endsWith(".jsonl")).flatMap((f) => rows(join(subDir, f))) : [];
  const cwds = new Set<string>(), branches = new Set<string>(), models: Record<string, number> = {};
  let version = "", entrypoint = "", slug = "", mode = "";
  for (const e of ents) {
    if (e.cwd) cwds.add(e.cwd);
    if (e.gitBranch && e.gitBranch !== "HEAD") branches.add(e.gitBranch);
    if (e.version) version = e.version;
    if (e.entrypoint) entrypoint = e.entrypoint;
    if (e.slug) slug = e.slug;
    if (e.permissionMode) mode = e.permissionMode;
    const m = e.type === "assistant" && e.message?.model;
    if (m && m !== "<synthetic>") models[m] = (models[m] || 0) + 1;
  }
  for (const e of subs) { if (e.cwd) cwds.add(e.cwd); if (e.gitBranch && e.gitBranch !== "HEAD") branches.add(e.gitBranch); }
  const roots = [...new Set([...cwds].map((c) => c.replace(/\/\.worktrees\/.*$/, "")))];
  const root = roots.find((r) => existsSync(r)) ?? roots[0] ?? "";
  const repo = root ? repoUrl(root) : "";
  const worktrees = [...new Set([...cwds].map((c) => c.match(/\/\.worktrees\/([^/]+)/)?.[1]).filter(Boolean))];
  const prs = repo ? [...branches].filter((b) => b !== "main" && b !== "master").flatMap((b) => { const j = sh(["gh", "pr", "list", "-R", repo, "--head", b, "--state", "all", "--json", "number,title,url,state"]); try { return JSON.parse(j || "[]"); } catch { return []; } }) : [];
  const plan = slug && existsSync(join(homedir(), ".claude/plans", `${slug}.md`)) ? `~/.claude/plans/${slug}.md` : "";
  s.meta = { root: root.replace(homedir(), "~"), repo, branches: [...branches], worktrees, prs, version, entrypoint, mode, slug, plan, models: Object.entries(models).sort((a, b) => b[1] - a[1]) };
}
writeFileSync(tlPath, JSON.stringify(tl));
for (const s of tl.sessions) console.log(s.id, JSON.stringify({ ...s.meta, prs: s.meta?.prs.map((p: any) => `#${p.number} ${p.state}`) }));
