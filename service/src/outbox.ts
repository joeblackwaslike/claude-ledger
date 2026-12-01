import type { Ledger } from "./ledger";

const DAY = 24 * 36e5;
const MAX_PENDING = 10;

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
}

/** Undelivered notifications from the last 24 hours, oldest first, at most 10. */
export function pendingNotifications(ledger: Ledger, now: Date): PendingNotification[] {
  return ledger.db
    .query(
      "SELECT id, ts, kind, title, body FROM notifications WHERE delivered_ts IS NULL AND ts >= ? ORDER BY id LIMIT ?",
    )
    .all(new Date(now.getTime() - DAY).toISOString(), MAX_PENDING) as PendingNotification[];
}

/** Marks the given notification ids delivered and returns how many rows changed. */
export function ackNotifications(ledger: Ledger, ids: number[], now: Date): number {
  const stmt = ledger.db.query(
    "UPDATE notifications SET delivered_ts = ? WHERE id = ? AND delivered_ts IS NULL",
  );
  return ledger.transaction(() =>
    ids.reduce((n, id) => n + stmt.run(now.toISOString(), id).changes, 0),
  );
}
