import { Database } from "bun:sqlite";
import { existsSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

export type LegacyImportResult = {
  copied: boolean;
  reason: "copied" | "dest-exists" | "no-source" | "failed";
  rows?: number;
};

export function importLegacyLedger(src: string, dest: string): LegacyImportResult {
  if (existsSync(dest)) return { copied: false, reason: "dest-exists" };
  if (!existsSync(src)) return { copied: false, reason: "no-source" };
  const tmp = join(dirname(dest), `.import-${process.pid}.tmp`);
  let source: Database | undefined;
  try {
    source = new Database(src, { readonly: true });
    source.run("VACUUM INTO ?", [tmp]);
    source.close();
    source = undefined;
    const copy = new Database(tmp, { readonly: true });
    const { c } = copy.query("SELECT count(*) AS c FROM ingest_state").get() as { c: number };
    copy.close();
    renameSync(tmp, dest);
    return { copied: true, reason: "copied", rows: c };
  } catch {
    source?.close();
    rmSync(tmp, { force: true });
    return { copied: false, reason: "failed" };
  }
}
