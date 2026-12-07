import { describe, expect, test } from "bun:test";
import type { Breakdown } from "../src/startup/types";
import {
  byTokensDesc,
  cardOrder,
  checkTone,
  friendlyFailure,
  groupShare,
  pollDelay,
} from "../web/src/breakdown-model";
import { breakdownHtml, errorHtml } from "../web/src/breakdown-view";
import { esc } from "../web/src/format";

const base = (over: Partial<Breakdown> = {}): Breakdown => ({
  sessionId: "7e1c3a56-0000-0000-0000-000000000000",
  agentId: null,
  status: "ok",
  model: "claude-sonnet-5-5",
  ts: "2026-12-01T10:00:00.000Z",
  recorded: 1000,
  counted: 900,
  groups: [],
  listings: null,
  framing: 10,
  notCounted: { tokens: 100, labels: ["Environment"] },
  check: { recorded: 1000, counted: 900, difference: 100, text: "Recorded 1,000 = 900 + 100" },
  reason: null,
  ...over,
});

const withDiff = (difference: number | null, labels: string[]) =>
  base({
    notCounted: { tokens: difference, labels },
    check: { recorded: 1000, counted: 900, difference, text: "t" },
  });

describe("checkTone", () => {
  test("is ok when the difference is exactly zero", () => {
    expect(checkTone(withDiff(0, []))).toBe("ok");
  });
  test("is ok when a positive difference is explained by held-back labels", () => {
    expect(checkTone(withDiff(120, ["Your prompt"]))).toBe("ok");
  });
  test("is bad when a positive difference has no held-back labels", () => {
    expect(checkTone(withDiff(120, []))).toBe("bad");
  });
  test("is bad when counted configuration exceeds the recorded size", () => {
    expect(checkTone(withDiff(-5, ["Environment"]))).toBe("bad");
  });
  test("is none when there is no difference to judge", () => {
    expect(checkTone(withDiff(null, []))).toBe("none");
  });
});

describe("groupShare", () => {
  test("is null when the recorded size is missing", () => {
    expect(groupShare(500, null)).toBeNull();
  });
  test("is null when the recorded size is zero", () => {
    expect(groupShare(500, 0)).toBeNull();
  });
  test("divides tokens by the recorded size", () => {
    expect(groupShare(250, 1000)).toBe(0.25);
  });
});

test("pollDelay is two seconds", () => {
  expect(pollDelay).toBe(2000);
});

describe("breakdownHtml", () => {
  test("escapes labels, sources and held-back names", () => {
    const html = breakdownHtml(
      base({
        groups: [
          {
            group: "Instructions",
            tokens: 10,
            rows: [{ label: "<img src=x onerror=1>", tokens: 10 }],
          },
        ],
        listings: {
          rows: [{ name: "Skill listing", count: 1, tokens: 5 }],
          bySource: [
            { listing: "skill", rows: [{ source: "plugin · <b>x</b>", entries: 1, tokens: 5 }] },
          ],
          header: 0,
        },
        notCounted: { tokens: 100, labels: ["<script>alert(1)</script>"] },
      }),
      null,
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;img");
  });

  test("shows the reason and the recorded size, with no counted numbers, for a missing request", () => {
    const html = breakdownHtml(
      base({
        status: "no-request",
        counted: null,
        reason: "no request record, can't itemize",
        notCounted: { tokens: null, labels: [] },
        check: { recorded: 1000, counted: null, difference: null, text: "x" },
      }),
      null,
    );
    expect(html).toContain("no request record, can&#39;t itemize");
    expect(html).toContain("1,000");
    expect(html).not.toContain("counted configuration");
  });

  test("titles a subagent with its type and parent", () => {
    const html = breakdownHtml(base({ agentId: "a1bcdef0" }), {
      sessionId: "s",
      agentId: "a1bcdef0",
      agentType: "Explore",
      parentSessionId: "abcdef0123456789",
      project: "p",
      ts: "2026-12-01T10:00:00.000Z",
      model: "m",
      startup: 1,
      cacheWrite: 1,
      input: 1,
      cacheReadShare: 0,
      output: 1,
      turns: 1,
      status: "ok",
      spike: null,
    });
    expect(html).toContain("Subagent startup · Explore · dispatched by abcdef01");
  });
});

describe("hostile text", () => {
  const H = `<i-x a="1" b='2'>&`;
  const ESCAPED = esc(H);
  const row = {
    sessionId: "s",
    agentId: "a1",
    agentType: H,
    parentSessionId: H,
    project: H,
    ts: "2026-12-01T10:00:00.000Z",
    model: H,
    startup: 1,
    cacheWrite: 1,
    input: 1,
    cacheReadShare: 0,
    output: 1,
    turns: 1,
    status: "ok" as const,
    spike: null,
  };

  test("every interpolated string field of a measured breakdown is escaped", () => {
    const html = breakdownHtml(
      base({
        agentId: "a1",
        model: H,
        groups: [
          {
            group: H as unknown as Breakdown["groups"][number]["group"],
            tokens: 4,
            rows: [{ label: H, tokens: 4 }],
          },
        ],
        listings: {
          rows: [{ name: "Skill listing", count: 1, tokens: 5 }],
          bySource: [{ listing: "skill", rows: [{ source: H, entries: 1, tokens: 5 }] }],
          header: 0,
        },
        notCounted: { tokens: 1, labels: [H] },
        check: { recorded: 1000, counted: 900, difference: 100, text: H },
      }),
      row,
    );
    expect(html).not.toContain("<i-x");
    expect(html).not.toContain(" b='2'");
    expect(html).toContain(ESCAPED);
    for (const field of ["Subagent startup", "<summary>", "lc-row", "foot", "tile"])
      expect(html).toContain(field);
  });

  test("the failure view escapes the reason and the model", () => {
    const html = breakdownHtml(
      base({
        status: "no-request",
        model: H,
        counted: null,
        reason: H,
        notCounted: { tokens: null, labels: [] },
        check: { recorded: 1000, counted: null, difference: null, text: H },
      }),
      null,
    );
    expect(html).not.toContain("<i-x");
    expect(html).toContain(ESCAPED);
  });

  test("errorHtml escapes quotes in the tooltip and the text", () => {
    const html = errorHtml(H);
    expect(html).not.toContain("<i-x");
    expect(errorHtml(`rate " limited`)).not.toContain('" limited"');
  });
});

describe("ordering", () => {
  const g = (group: Breakdown["groups"][number]["group"], tokens: number, rows: number[] = []) => ({
    group,
    tokens,
    rows: rows.map((t, i) => ({ label: `r${i}`, tokens: t })),
  });

  test("byTokensDesc sorts descending and keeps ties in incoming order", () => {
    const out = byTokensDesc([
      { n: "a", tokens: 5 },
      { n: "b", tokens: 9 },
      { n: "c", tokens: 5 },
    ]);
    expect(out.map((x) => x.n)).toEqual(["b", "a", "c"]);
  });

  test("cardOrder sorts groups and their rows by tokens descending", () => {
    const out = cardOrder(
      base({
        groups: [
          g("Hook output", 21, [21]),
          g("Instructions", 69, [17, 26, 26]),
          g("System prompt", 71),
        ],
      }),
    );
    expect(out.map((x) => x.group)).toEqual(["System prompt", "Instructions", "Hook output"]);
    expect(out[1]?.rows.map((r) => r.tokens)).toEqual([26, 26, 17]);
  });

  test("breakdownHtml places the Listings card by its group tokens and keeps its four rows in fixed order", () => {
    const html = breakdownHtml(
      base({
        groups: [g("Listings", 50), g("Instructions", 80, [1, 2]), g("Tool definitions", 20)],
        listings: {
          rows: [
            { name: "Deferred tool list", count: 1, tokens: 30 },
            { name: "Skill listing", count: 1, tokens: 23 },
            { name: "Agent listing", count: 1, tokens: 33 },
            { name: "Command listing", count: 1, tokens: 25 },
          ],
          bySource: [],
          header: 0,
        },
      }),
      null,
    );
    const cards = [...html.matchAll(/<summary>([^<]+)<span>|lc-title"><span>([^<]+)<\/span>/g)].map(
      (m) => m[1] ?? m[2],
    );
    expect(cards).toEqual(["Instructions", "Listings", "Tool definitions"]);
    const rows = [...html.matchAll(/lc-g lc-row"[^>]*><span><button[^>]*>([^<]+)<\/button>/g)].map(
      (m) => m[1],
    );
    expect(rows).toEqual([
      "Skill listing",
      "Command listing",
      "Agent listing",
      "Deferred tool list",
    ]);
  });

  test("cardOrder adds a zero-token Listings card only when there is a listings block and no Listings group", () => {
    const listings = { rows: [], bySource: [], header: 0 };
    const injected = cardOrder(base({ groups: [g("System prompt", 5)], listings }));
    expect(injected.map((x) => [x.group, x.tokens])).toEqual([
      ["System prompt", 5],
      ["Listings", 0],
    ]);
    expect(cardOrder(base({ groups: [g("System prompt", 5)] })).map((x) => x.group)).toEqual([
      "System prompt",
    ]);
    const present = cardOrder(base({ groups: [g("Listings", 9)], listings }));
    expect(present.filter((x) => x.group === "Listings")).toHaveLength(1);
  });
});

describe("failure text", () => {
  test("maps each fixed reason to a sentence and keeps the reason as the detail", () => {
    for (const raw of [
      "rate limited",
      "token expired",
      "network error",
      "HTTP 500",
      "transcript changed",
      "transcript unavailable",
      "internal error",
      "unexpected response",
    ]) {
      const f = friendlyFailure(raw);
      expect(f.detail).toBe(raw);
      expect(f.text).not.toBe(raw);
      expect(f.text.endsWith(".")).toBe(true);
    }
    expect(friendlyFailure("HTTP 503").text).toContain("HTTP 503");
    expect(friendlyFailure("rate limited").text).toBe(
      "Anthropic is rate limiting the counting requests. Try again in a minute.",
    );
    expect(friendlyFailure("transcript unavailable").text).toBe(
      "The transcript isn't available to measure.",
    );
  });

  test("passes unknown text through and puts the raw reason in the tooltip", () => {
    expect(friendlyFailure("Not signed in.")).toEqual({ text: "Not signed in.", detail: null });
    const html = errorHtml("rate limited");
    expect(html).toContain('title="rate limited"');
    expect(html).toContain("rate limiting");
    expect(errorHtml("<b>x</b>")).not.toContain("<b>");
  });
});
