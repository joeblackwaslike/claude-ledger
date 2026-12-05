import { appendFileSync, chmodSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

export const LOG_CAP_BYTES = 1024 * 1024;

/**
 * Opens the service log; rotates to `service.log.1` at open and before any append once the file is past the cap.
 * A failed rotation never blocks the append, and the size counter restarts so the rename is retried only after another cap's worth of writes.
 */
export function openLog(
  dataDir: string,
  capBytes: number = LOG_CAP_BYTES,
): (message: string) => void {
  const path = join(dataDir, "service.log");
  let size = 0;
  try {
    size = statSync(path).size;
  } catch {}
  const rotate = (): void => {
    try {
      renameSync(path, `${path}.1`);
    } catch {}
    size = 0;
  };
  if (size > capBytes) rotate();
  return (message) => {
    console.error(message);
    const line = `${new Date().toISOString()} ${message}\n`;
    const bytes = Buffer.byteLength(line);
    if (size > capBytes) rotate();
    try {
      appendFileSync(path, line, { mode: 0o600 });
      size += bytes;
      chmodSync(path, 0o600);
    } catch {}
  };
}
