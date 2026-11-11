import { basename } from "node:path";

export function repoRootOf(cwd: string): string {
  const i = cwd.indexOf("/.worktrees/");
  return i >= 0 ? cwd.slice(0, i) : cwd;
}

export function projectOf(cwd: string): string {
  if (/\/\.claude-mem\/observer-sessions[^/]*(\/|$)/.test(cwd)) return "claude-mem";
  return basename(repoRootOf(cwd));
}
