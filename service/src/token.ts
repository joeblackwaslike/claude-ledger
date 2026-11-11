import { execFileSync } from "node:child_process";

export function readToken(): string | null {
  try {
    const out = execFileSync(
      "security",
      ["find-generic-password", "-s", "quota-ledger-oauth", "-w"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    if (out) return out;
  } catch {}
  return process.env.CLAUDE_OAUTH_TOKEN?.trim() || null;
}
