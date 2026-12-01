import { appendFileSync, chmodSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

export const LOG_CAP_BYTES = 1024 * 1024;

export function openLog(dataDir: string): (message: string) => void {
  const path = join(dataDir, "service.log");
  try {
    if (statSync(path).size > LOG_CAP_BYTES) renameSync(path, `${path}.1`);
  } catch {}
  return (message) => {
    console.error(message);
    try {
      appendFileSync(path, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
    } catch {}
  };
}
