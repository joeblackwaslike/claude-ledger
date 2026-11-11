import type { Ledger } from "./ledger";

const TTL_MS = 24 * 60 * 60 * 1000;

export type PrLookup = (branch: string, repo: string) => number | null;

export function ghPrLookup(branch: string, _repo: string): number | null {
  const res = Bun.spawnSync(
    ["gh", "pr", "list", "--head", branch, "--state", "all", "--json", "number", "--limit", "1"],
    { stdout: "pipe", stderr: "ignore" },
  );
  if (res.exitCode !== 0) return null;
  try {
    const parsed = JSON.parse(res.stdout.toString()) as Array<{ number: number }>;
    return parsed[0]?.number ?? null;
  } catch {
    return null;
  }
}

export function cachedPr(
  ledger: Ledger,
  lookup: PrLookup,
  branch: string,
  repo: string,
  now = Date.now(),
): number | null {
  const hit = ledger.db
    .query("SELECT pr, fetched_at FROM pr_cache WHERE branch = ? AND repo = ?")
    .get(branch, repo) as { pr: number | null; fetched_at: string } | null;
  if (hit && now - Date.parse(hit.fetched_at) < TTL_MS) return hit.pr;
  const pr = lookup(branch, repo);
  ledger.db
    .query(
      "INSERT INTO pr_cache (branch, repo, pr, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (branch, repo) DO UPDATE SET pr = excluded.pr, fetched_at = excluded.fetched_at",
    )
    .run(branch, repo, pr, new Date(now).toISOString());
  return pr;
}
