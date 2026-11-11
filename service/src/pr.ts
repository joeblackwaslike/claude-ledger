import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Ledger } from "./ledger";

const TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 60 * 60 * 1000;

export type PrLookup = (branch: string, repoRoot: string) => Promise<number | null>;
export type Spawn = (cmd: string[], cwd: string) => Promise<{ exitCode: number; stdout: string }>;

export const bunSpawn: Spawn = async (cmd, cwd) => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "ignore" });
  const stdout = await new Response(proc.stdout).text();
  return { exitCode: await proc.exited, stdout };
};

export function ghPrLookup(spawn: Spawn = bunSpawn): PrLookup {
  return async (branch, repoRoot) => {
    const res = await spawn(
      ["gh", "pr", "list", "--head", branch, "--state", "all", "--json", "number", "--limit", "1"],
      repoRoot,
    );
    if (res.exitCode !== 0) throw new Error(`gh pr list exited ${res.exitCode}`);
    const parsed = JSON.parse(res.stdout) as Array<{ number: number }>;
    return parsed[0]?.number ?? null;
  };
}

export function cachedPr(
  ledger: Ledger,
  branch: string,
  repo: string,
  now = Date.now(),
): { hit: boolean; pr: number | null } {
  const row = ledger.db
    .query("SELECT pr, fetched_at FROM pr_cache WHERE branch = ? AND repo = ?")
    .get(branch, repo) as { pr: number | null; fetched_at: string } | null;
  if (row && now - Date.parse(row.fetched_at) < TTL_MS) return { hit: true, pr: row.pr };
  return { hit: false, pr: null };
}

export async function refreshPr(
  ledger: Ledger,
  lookup: PrLookup,
  branch: string,
  repo: string,
  repoRoot: string,
  now = Date.now(),
): Promise<void> {
  if (!branch || branch === "HEAD" || !existsSync(join(repoRoot, ".git"))) return;
  if (cachedPr(ledger, branch, repo, now).hit) return;
  let pr: number | null = null;
  let fetchedAt = now;
  try {
    pr = await lookup(branch, repoRoot);
  } catch {
    fetchedAt = now - (TTL_MS - FAILURE_TTL_MS);
  }
  ledger.db
    .query(
      "INSERT INTO pr_cache (branch, repo, pr, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (branch, repo) DO UPDATE SET pr = excluded.pr, fetched_at = excluded.fetched_at",
    )
    .run(branch, repo, pr, new Date(fetchedAt).toISOString());
}
