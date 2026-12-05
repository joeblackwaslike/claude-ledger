import { execFileSync } from "node:child_process";
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

export type LockResult = { acquired: true; release: () => void } | { acquired: false; pid: number };
export type LockOpts = { match?: string; unreadableGraceMs?: number };

const alive = (pid: number, match: string): boolean => {
  try {
    process.kill(pid, 0);
  } catch (e) {
    if ((e as { code?: string }).code !== "EPERM") return false;
  }
  try {
    const cmd = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    });
    return cmd.includes(match);
  } catch {
    return false;
  }
};

const readPid = (path: string): number => {
  try {
    return Number.parseInt(readFileSync(path, "utf8"), 10);
  } catch {
    return Number.NaN;
  }
};

const freshlyWritten = (path: string, graceMs: number): boolean => {
  try {
    return Date.now() - statSync(path).mtimeMs < graceMs;
  } catch {
    return false;
  }
};

export function acquireLock(path: string, pid = process.pid, opts: LockOpts = {}): LockResult {
  const match = opts.match ?? "claude-ledger";
  const grace = opts.unreadableGraceMs ?? 5000;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const fd = openSync(tmp, "wx");
    writeSync(fd, String(pid));
    closeSync(fd);
    try {
      linkSync(tmp, path);
      unlinkSync(tmp);
      return {
        acquired: true,
        release: () => {
          try {
            unlinkSync(path);
          } catch {}
        },
      };
    } catch (e) {
      unlinkSync(tmp);
      if ((e as { code?: string }).code !== "EEXIST") throw e;
    }
    const holder = readPid(path);
    if (Number.isFinite(holder)) {
      if (alive(holder, match)) return { acquired: false, pid: holder };
    } else if (freshlyWritten(path, grace)) {
      return { acquired: false, pid: holder };
    }
    try {
      unlinkSync(path);
    } catch {}
  }
  return { acquired: false, pid: readPid(path) };
}
