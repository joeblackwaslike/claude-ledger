import type { Ledger } from "./ledger";

const DAY = 24 * 36e5;
const MAX_PENDING = 10;
const KEEP = 7 * DAY;

export type PendingNotification = {
  id: number;
  ts: string;
  kind: string;
  title: string;
  body: string;
};

/** Queues one notification for the menu bar app to show. */
export function queueNotification(
  ledger: Ledger,
  kind: string,
  title: string,
  body: string,
  now: Date,
): void {
  ledger.db
    .query("INSERT INTO notifications (ts, kind, title, body) VALUES (?, ?, ?, ?)")
    .run(now.toISOString(), kind, title, body);
  prune(ledger, now);
}

function prune(ledger: Ledger, now: Date): void {
  ledger.db
    .query("DELETE FROM notifications WHERE ts < ?")
    .run(new Date(now.getTime() - KEEP).toISOString());
}

/** Marks every undelivered notification delivered, so alerts raised before a pause are never posted. */
export function dropPending(ledger: Ledger, now: Date): void {
  ledger.db
    .query("UPDATE notifications SET delivered_ts = ? WHERE delivered_ts IS NULL")
    .run(now.toISOString());
}

/** Undelivered notifications from the last 24 hours, oldest first, at most 10. */
export function pendingNotifications(ledger: Ledger, now: Date): PendingNotification[] {
  return ledger.db
    .query(
      "SELECT id, ts, kind, title, body FROM notifications WHERE delivered_ts IS NULL AND ts >= ? ORDER BY id LIMIT ?",
    )
    .all(new Date(now.getTime() - DAY).toISOString(), MAX_PENDING) as PendingNotification[];
}

/** Marks the given notification ids delivered, prunes rows older than 7 days, and returns how many rows were acked. */
export function ackNotifications(ledger: Ledger, ids: number[], now: Date): number {
  const stmt = ledger.db.query(
    "UPDATE notifications SET delivered_ts = ? WHERE id = ? AND delivered_ts IS NULL",
  );
  return ledger.transaction(() => {
    const acked = ids.reduce((n, id) => n + stmt.run(now.toISOString(), id).changes, 0);
    prune(ledger, now);
    return acked;
  });
}
