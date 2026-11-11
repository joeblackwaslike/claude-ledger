import { execFileSync } from "node:child_process";

type Exec = (cmd: string, args: string[]) => string;

const securityExec: Exec = (cmd, args) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

export function readToken(
  exec: Exec = securityExec,
  env: Record<string, string | undefined> = process.env,
): string | null {
  try {
    const out = exec("security", [
      "find-generic-password",
      "-s",
      "quota-ledger-oauth",
      "-w",
    ]).trim();
    if (out) return out;
  } catch {}
  return env.CLAUDE_OAUTH_TOKEN?.trim() || null;
}
