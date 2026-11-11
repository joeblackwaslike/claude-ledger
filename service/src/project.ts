import { basename } from "node:path";

export function projectOf(cwd: string): string {
  const i = cwd.indexOf("/.worktrees/");
  return basename(i >= 0 ? cwd.slice(0, i) : cwd);
}
