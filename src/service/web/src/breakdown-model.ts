import type { Breakdown } from "../../src/startup/types";

export const pollDelay = 2000;

/** Judges the check: ok when the recorded size is matched or the gap is explained by held-back pieces, bad when counted exceeds recorded or a gap is unexplained, none when there is nothing to compare. */
export function checkTone(b: Breakdown): "ok" | "bad" | "none" {
  const d = b.check.difference;
  if (d === null) return "none";
  if (d === 0) return "ok";
  return d > 0 && b.notCounted.labels.length > 0 ? "ok" : "bad";
}

/** Returns a group's share (0 to 1) of the recorded size, or null when there is no recorded size to divide by. */
export function groupShare(tokens: number, recorded: number | null): number | null {
  return recorded === null || recorded <= 0 ? null : tokens / recorded;
}

/** Returns a copy sorted by tokens, largest first; ties keep their incoming order. */
export function byTokensDesc<T extends { tokens: number }>(xs: readonly T[]): T[] {
  return xs
    .map((x, i) => ({ x, i }))
    .sort((a, b) => b.x.tokens - a.x.tokens || a.i - b.i)
    .map((e) => e.x);
}

/** Orders the group cards by tokens descending with each group's rows ordered the same way; a Listings entry with zero tokens is added when the breakdown has a listings block but no Listings group. */
export function cardOrder(b: Breakdown): Breakdown["groups"] {
  const groups = b.groups.map((g) => ({ ...g, rows: byTokensDesc(g.rows) }));
  if (b.listings !== null && !groups.some((g) => g.group === "Listings"))
    groups.push({ group: "Listings", tokens: 0, rows: [] });
  return byTokensDesc(groups);
}

const LISTING_ORDER = ["Skill listing", "Command listing", "Agent listing", "Deferred tool list"];

/** Returns the listing rows in their fixed display order (skill, command, agent, deferred), whatever order they arrive in. */
export function listingRowOrder<T extends { name: string }>(rows: readonly T[]): T[] {
  const at = (n: string) => LISTING_ORDER.indexOf(n);
  return rows.slice().sort((a, b) => at(a.name) - at(b.name));
}

const FAILURES: [RegExp, (m: RegExpExecArray) => string][] = [
  [
    /^rate limited$/,
    () => "Anthropic is rate limiting the counting requests. Try again in a minute.",
  ],
  [
    /^token expired$/,
    () => "Your Claude Code sign-in has expired. Open Claude Code to refresh it, then retry.",
  ],
  [/^network error$/, () => "Couldn't reach Anthropic. Check the connection and retry."],
  [/^HTTP (\d+)$/, (m) => `Anthropic answered with an error (HTTP ${m[1]}). Retry in a moment.`],
  [/^transcript changed$/, () => "The transcript changed while it was being measured. Retry."],
  [/^transcript unavailable$/, () => "The transcript isn't available to measure."],
  [/^internal error$/, () => "The service hit an internal error while measuring. Retry later."],
  [/^unexpected response$/, () => "Anthropic's answer wasn't in the expected form. Retry later."],
];

/** Turns a fixed service failure reason into a short sentence; any other text is returned unchanged with no detail. */
export function friendlyFailure(raw: string): { text: string; detail: string | null } {
  for (const [re, say] of FAILURES) {
    const m = re.exec(raw);
    if (m) return { text: say(m), detail: raw };
  }
  return { text: raw, detail: null };
}
