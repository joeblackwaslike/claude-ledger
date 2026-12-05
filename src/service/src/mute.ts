import type { Ledger } from "./ledger";

const KEY = "alerts.muted_until";
const MIN = 6e4;
/** Pause lengths, in minutes, the alert mute accepts. */
export const ALLOWED_MINUTES = [15, 60, 360, 1440] as const;

export type Pause = { minutes: number } | { forever: true };

/** Reads the active alert mute: an ISO expiry, `forever`, or null when alerts are not muted. */
export function mutedUntil(ledger: Ledger, now: Date): string | "forever" | null {
  const r = ledger.db.query("SELECT value FROM settings WHERE key = ?").get(KEY) as {
    value: string;
  } | null;
  if (!r) return null;
  if (r.value === "forever") return "forever";
  return Date.parse(r.value) > now.getTime() ? r.value : null;
}

function store(ledger: Ledger, value: string): void {
  ledger.db
    .query(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    )
    .run(KEY, value);
}

/** Mutes alert notifications for 15, 60, 360 or 1440 minutes, or forever. Returns the stored expiry. */
export function pauseFor(ledger: Ledger, now: Date, pause: Pause): string | "forever" {
  if ("forever" in pause) {
    store(ledger, "forever");
    return "forever";
  }
  if (!(ALLOWED_MINUTES as readonly number[]).includes(pause.minutes))
    throw new RangeError("unsupported pause length");
  const until = new Date(now.getTime() + pause.minutes * MIN).toISOString();
  store(ledger, until);
  return until;
}

/** Clears any alert mute. */
export function resumeAlerts(ledger: Ledger): void {
  ledger.db.query("DELETE FROM settings WHERE key = ?").run(KEY);
}
