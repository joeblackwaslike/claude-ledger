import { Database } from "bun:sqlite";
import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type LegacyImportResult = {
  copied: boolean;
  reason: "copied" | "dest-exists" | "no-source" | "failed";
  rows?: number;
  error?: string;
};

export const IMPORT_PENDING = "import-pending";

function removeStaleTemps(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (name.startsWith(".import-") && name.endsWith(".tmp"))
      rmSync(join(folder, name), { force: true });
  }
}

function markPending(marker: string): boolean {
  try {
    writeFileSync(marker, "");
    return true;
  } catch {
    return false;
  }
}

export function importLegacyLedger(src: string, dest: string): LegacyImportResult {
  const folder = dirname(dest);
  const marker = join(folder, IMPORT_PENDING);
  const pending = existsSync(marker);
  if (existsSync(dest) && !pending) return { copied: false, reason: "dest-exists" };
  if (!existsSync(src)) return { copied: false, reason: "no-source" };
  const tmp = join(folder, `.import-${process.pid}.tmp`);
  let source: Database | undefined;
  try {
    removeStaleTemps(folder);
    source = new Database(src, { readonly: true });
    source.run("VACUUM INTO ?", [tmp]);
    source.close();
    source = undefined;
    const copy = new Database(tmp, { readonly: true });
    const { c } = copy.query("SELECT count(*) AS c FROM ingest_state").get() as { c: number };
    copy.close();
    for (const suffix of ["-wal", "-shm"]) rmSync(`${dest}${suffix}`, { force: true });
    renameSync(tmp, dest);
    rmSync(marker, { force: true });
    return { copied: true, reason: "copied", rows: c };
  } catch (e) {
    source?.close();
    rmSync(tmp, { force: true });
    markPending(marker);
    const err = e instanceof Error ? e : new Error(String(e));
    return { copied: false, reason: "failed", error: `${err.name}: ${err.message}` };
  }
}
