import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { Ledger } from "./ledger";
import type { MeterRow } from "./types";

type StatuslineLine = {
  ts?: string;
  rate_limits?: Record<string, { used_percentage?: number; resets_at?: number }> | null;
};

const WINDOW_MAP: Record<string, string> = { five_hour: "5h", seven_day: "7d" };

export function importStatuslineInbox(ledger: Ledger, path: string): number {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return 0;
  }
  try {
    const st = fstatSync(fd);
    const stored = ledger.getOffset(path);
    const start = stored && stored.offset <= st.size ? stored.offset : 0;
    const buf = Buffer.alloc(st.size - start);
    readSync(fd, buf, 0, buf.length, start);
    const end = buf.lastIndexOf(0x0a) + 1;
    const rows: MeterRow[] = [];
    for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
      if (!line) continue;
      let rec: StatuslineLine;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof rec !== "object" || rec === null || !rec.ts || !rec.rate_limits) continue;
      for (const [key, w] of Object.entries(rec.rate_limits)) {
        if (typeof w?.used_percentage !== "number") continue;
        rows.push({
          ts: rec.ts,
          source: "statusline",
          window: WINDOW_MAP[key] ?? key,
          utilization: w.used_percentage / 100,
          resetsAt: w.resets_at ?? null,
          status: null,
        });
      }
    }
    ledger.transaction(() => {
      ledger.insertMeter(rows);
      ledger.setOffset(path, start + end, Math.floor(st.mtimeMs));
    });
    return rows.length;
  } finally {
    closeSync(fd);
  }
}
