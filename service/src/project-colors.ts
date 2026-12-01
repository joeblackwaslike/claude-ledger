import type { Ledger } from "./ledger";

const PALETTE_SIZE = 6;

type Stored = { project: string; idx: number };

function firstUsageOrder(ledger: Ledger, names: string[]): string[] {
  const rows = ledger.db
    .query(
      "SELECT project, MIN(substr(ts, 1, 19)) AS first FROM usage WHERE project IN (SELECT value FROM json_each(?)) GROUP BY project",
    )
    .all(JSON.stringify(names)) as { project: string; first: string }[];
  const first = new Map(rows.map((r) => [r.project, r.first]));
  return [...names].sort((a, b) =>
    (first.get(a) ?? "\uffff").localeCompare(first.get(b) ?? "\uffff"),
  );
}

function freeIndex(stored: Stored[]): number | null {
  const taken = new Set(stored.map((s) => s.idx));
  for (let i = 0; i < PALETTE_SIZE; i++) if (!taken.has(i)) return i;
  return null;
}

/**
 * Palette indices (0-5) for the projects in one row set. Known projects keep their index and have `last_seen` refreshed.
 * New ones are assigned in order of global first usage, taking a free index or else the index of the least recently seen
 * project that is not in `names`. A project is null only when every index belongs to a project in `names`.
 */
export function assignColors(
  ledger: Ledger,
  names: string[],
  now: Date,
): Map<string, number | null> {
  const seen = now.toISOString();
  const result = new Map<string, number | null>();
  ledger.transaction(() => {
    const stored = ledger.db.query("SELECT project, idx FROM project_colors").all() as Stored[];
    const byName = new Map(stored.map((s) => [s.project, s.idx]));
    const touch = ledger.db.query("UPDATE project_colors SET last_seen = ? WHERE project = ?");
    const fresh: string[] = [];
    for (const name of names) {
      const idx = byName.get(name);
      if (idx === undefined) fresh.push(name);
      else {
        touch.run(seen, name);
        result.set(name, idx);
      }
    }
    if (fresh.length === 0) return;
    const present = new Set(names);
    for (const name of firstUsageOrder(ledger, fresh)) {
      let idx = freeIndex(stored);
      if (idx === null) {
        const victim = ledger.db
          .query("SELECT project, idx FROM project_colors ORDER BY coalesce(last_seen, ''), idx")
          .all()
          .find((r) => !present.has((r as Stored).project)) as Stored | undefined;
        if (!victim) {
          result.set(name, null);
          continue;
        }
        ledger.db.query("DELETE FROM project_colors WHERE project = ?").run(victim.project);
        stored.splice(
          stored.findIndex((s) => s.project === victim.project),
          1,
        );
        idx = victim.idx;
      }
      ledger.db
        .query("INSERT INTO project_colors (project, idx, last_seen) VALUES (?, ?, ?)")
        .run(name, idx, seen);
      stored.push({ project: name, idx });
      result.set(name, idx);
    }
  });
  return new Map(names.map((n) => [n, result.get(n) ?? null]));
}
