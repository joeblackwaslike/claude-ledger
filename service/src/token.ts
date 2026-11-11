import { execFileSync } from "node:child_process";

type Exec = (cmd: string, args: string[]) => string;

export const KEYCHAIN_TIMEOUT_MS = 5000;

export const makeSecurityExec =
  (run: typeof execFileSync = execFileSync): Exec =>
  (cmd, args) =>
    run(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: KEYCHAIN_TIMEOUT_MS,
    });

const securityExec = makeSecurityExec();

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
