import type { Ledger } from "./ledger";

const PALETTE_SIZE = 6;

/** Stable palette index (0-5) in first-seen order; null once the palette is used up. */
export function colorFor(ledger: Ledger, project: string): number | null {
  const found = ledger.db
    .query("SELECT idx FROM project_colors WHERE project = ?")
    .get(project) as {
    idx: number;
  } | null;
  if (found) return found.idx;
  const { n } = ledger.db.query("SELECT count(*) AS n FROM project_colors").get() as { n: number };
  if (n >= PALETTE_SIZE) return null;
  ledger.db.query("INSERT INTO project_colors (project, idx) VALUES (?, ?)").run(project, n);
  return n;
}
