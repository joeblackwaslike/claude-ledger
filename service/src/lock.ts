import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export type LockResult = { acquired: true; release: () => void } | { acquired: false; pid: number };

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
};

const readPid = (path: string): number => {
  try {
    return Number.parseInt(readFileSync(path, "utf8"), 10);
  } catch {
    return Number.NaN;
  }
};

export function acquireLock(path: string, pid = process.pid): LockResult {
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx");
      writeSync(fd, String(pid));
      closeSync(fd);
      return {
        acquired: true,
        release: () => {
          try {
            unlinkSync(path);
          } catch {}
        },
      };
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
      const holder = readPid(path);
      if (Number.isFinite(holder) && alive(holder)) return { acquired: false, pid: holder };
      try {
        unlinkSync(path);
      } catch {}
    }
  }
  return { acquired: false, pid: readPid(path) };
}
