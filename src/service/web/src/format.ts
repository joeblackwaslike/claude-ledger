const DASH = "—";

/** Formats a count with thousands separators, or a dash when it was not measured. */
export function int(n: number | null): string {
  return n === null ? DASH : Math.round(n).toLocaleString("en-US");
}

/** Abbreviates a count to thousands with one decimal (`23.3K`), or a dash when null. */
export function k(n: number | null): string {
  if (n === null) return DASH;
  return Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(Math.round(n));
}

/** Formats a 0 to 1 share as a whole percent, or a dash when null. */
export function pct(share: number | null): string {
  return share === null ? DASH : `${Math.round(share * 100)}%`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");

/** Formats a millisecond timestamp in local time as `Dec 5 14:03`. */
export function stamp(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Formats an ISO timestamp in local time as `Dec 5 14:03`, or a dash when it does not parse. */
export function when(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? DASH : stamp(ms);
}

/** Escapes text for use inside HTML content or a quoted attribute. */
export function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
