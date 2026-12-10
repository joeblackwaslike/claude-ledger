import type { OutputPiece } from "../../src/startup/output";
import type { OutputPart } from "../../src/startup/parts";
import { keyOf, scopeOf } from "./piece-key";

export type TabItem = {
  key: string;
  name: string;
  group?: string;
  lead?: boolean;
  tokens: number;
  estimated: boolean;
  source: string;
  text: string;
};

export type Tab = {
  id: string;
  label: string;
  total: number;
  estimated: boolean;
  grouped: boolean;
  items: TabItem[];
  groupTotals: Map<string, number>;
};

const TABS = [
  { id: "system", label: "System prompt", grouped: false },
  { id: "tools", label: "Tools", grouped: false },
  { id: "mcp", label: "MCP", grouped: true },
  { id: "instructions", label: "Instructions", grouped: false },
  { id: "skills", label: "Skills", grouped: true },
  { id: "agents", label: "Agents", grouped: true },
  { id: "hooks", label: "Hooks", grouped: false },
  { id: "other", label: "Other", grouped: false },
] as const;

type TabId = (typeof TABS)[number]["id"];

const CHARS_PER_TOKEN = 3.5;
const MCP_TOOL = /^mcp__(.+?)__(.+)$/;
const PLUGIN_SERVER = /^plugin_[^_]+_/;
const MCP_HEADER = "MCP instructions header";
const LISTING_TOTALS = new Set(["Skill listing"]);

const guess = (text: string) => Math.round(text.length / CHARS_PER_TOKEN);

function wholeItem(
  p: OutputPiece,
  tokens: ReadonlyMap<string, number>,
  extra: Partial<TabItem> = {},
): TabItem {
  const counted = tokens.get(keyOf(scopeOf(p), p.label));
  return {
    key: "",
    name: p.label,
    tokens: counted ?? guess(p.text),
    estimated: counted === undefined,
    source: p.group,
    text: p.text,
    ...extra,
  };
}

function partItems(p: OutputPiece, tokens: ReadonlyMap<string, number>): TabItem[] {
  const counted = tokens.get(keyOf(scopeOf(p), p.label));
  return (p.parts ?? []).map((part: OutputPart) => ({
    key: "",
    name: part.name,
    group: part.source,
    ...(part.lead ? { lead: true } : {}),
    tokens:
      counted === undefined || p.text.length === 0
        ? guess(part.text)
        : Math.round((counted * part.text.length) / p.text.length),
    estimated: true,
    source: part.source,
    text: part.text,
  }));
}

function systemItem(pieces: OutputPiece[], tokens: ReadonlyMap<string, number>): TabItem[] {
  const blocks = pieces.filter((p) => p.group === "System prompt");
  if (blocks.length === 0) return [];
  const items = blocks.map((p) => wholeItem(p, tokens));
  return [
    {
      key: "",
      name: "System prompt",
      tokens: items.reduce((n, i) => n + i.tokens, 0),
      estimated: items.some((i) => i.estimated),
      source: "System prompt",
      text: blocks.map((p, i) => `[block ${i + 1} of ${blocks.length}]\n${p.text}`).join("\n\n"),
    },
  ];
}

type Routed = { tab: TabId; items: TabItem[]; total: number };

const pieceTotal = (p: OutputPiece, tokens: ReadonlyMap<string, number>) =>
  tokens.get(keyOf(scopeOf(p), p.label)) ?? guess(p.text);

const sumOf = (items: TabItem[]) => items.reduce((n, i) => n + i.tokens, 0);

const whole = (tab: TabId, items: TabItem[], p: OutputPiece, t: ReadonlyMap<string, number>) => ({
  tab,
  items,
  total: pieceTotal(p, t),
});

function splitOrWhole(
  tab: TabId,
  p: OutputPiece,
  tokens: ReadonlyMap<string, number>,
  fallback: Partial<TabItem>,
): Routed {
  const items = partItems(p, tokens);
  return whole(tab, items.length > 0 ? items : [wholeItem(p, tokens, fallback)], p, tokens);
}

type Servers = { display: Map<string, string>; plugins: string[] };

const toolSafe = (raw: string) => raw.replace(/[^A-Za-z0-9_-]/g, "_");

function serversOf(pieces: OutputPiece[]): Servers {
  const display = new Map<string, string>();
  const plugins = new Set<string>();
  for (const p of pieces)
    if (p.label === "MCP server instructions")
      for (const part of p.parts ?? []) {
        if (!part.lead) continue;
        const heading = (part.text.split("\n")[0] ?? "").replace(/^##\s+/, "").trim();
        const m = /^plugin:([^:]+):(.+)$/.exec(heading);
        if (m) plugins.add(toolSafe(m[1] ?? ""));
        const server = m ? (m[2] ?? heading) : heading;
        display.set(toolSafe(server), server);
      }
  return { display, plugins: [...plugins].toSorted((a, b) => b.length - a.length) };
}

function mcpServer(raw: string, servers: Servers): string {
  const prefix = servers.display.has(raw)
    ? undefined
    : servers.plugins.map((p) => `plugin_${p}_`).find((pre) => raw.startsWith(pre));
  const key = prefix
    ? raw.slice(prefix.length)
    : servers.display.has(raw)
      ? raw
      : raw.replace(PLUGIN_SERVER, "");
  return servers.display.get(key) ?? key;
}

function routeMcpInstructions(p: OutputPiece, tokens: ReadonlyMap<string, number>): Routed[] {
  const items = partItems(p, tokens);
  if (items.length === 0)
    return [
      whole("mcp", [wholeItem(p, tokens, { group: "unknown server", lead: true })], p, tokens),
    ];
  const headers = items.filter((i) => i.name === MCP_HEADER).map(({ group: _g, ...i }) => i);
  const servers = items.filter((i) => i.name !== MCP_HEADER);
  if (headers.length === 0) return [whole("mcp", servers, p, tokens)];
  if (servers.length === 0) return [whole("other", headers, p, tokens)];
  return [
    { tab: "mcp", items: servers, total: sumOf(servers) },
    { tab: "other", items: headers, total: sumOf(headers) },
  ];
}

function route(p: OutputPiece, tokens: ReadonlyMap<string, number>, servers: Servers): Routed[] {
  if (p.group === "System prompt") return [];
  if (LISTING_TOTALS.has(p.label) && !p.listing) return [];
  if (p.listing) return [splitOrWhole("skills", p, tokens, { group: p.label, source: p.label })];
  if (p.label === "Agent listing")
    return [splitOrWhole("agents", p, tokens, { group: p.label, source: p.label })];
  if (p.group === "Tool definitions") {
    if (p.label === "DeferredToolPlaceholder") return [];
    const m = MCP_TOOL.exec(p.label);
    if (!m)
      return [whole("tools", [wholeItem(p, tokens, { source: "built-in tools" })], p, tokens)];
    const server = mcpServer(m[1] ?? "", servers);
    const item = wholeItem(p, tokens, { name: m[2] ?? "", group: server, source: server });
    return [whole("mcp", [item], p, tokens)];
  }
  if (p.label === "MCP server instructions") return routeMcpInstructions(p, tokens);
  if (p.group === "Instructions" && p.label !== "Instructions wrapper")
    return [whole("instructions", [wholeItem(p, tokens)], p, tokens)];
  if (p.group === "Hook output") {
    if (p.parts) return [whole("hooks", partItems(p, tokens), p, tokens)];
    return [whole("hooks", [wholeItem(p, tokens, { name: p.hook ?? p.label })], p, tokens)];
  }
  return [whole("other", [wholeItem(p, tokens)], p, tokens)];
}

function finish(def: (typeof TABS)[number], items: TabItem[], total: number): Tab {
  const groupTotals = new Map<string, number>();
  if (def.grouped)
    for (const i of items)
      if (i.group !== undefined)
        groupTotals.set(i.group, (groupTotals.get(i.group) ?? 0) + i.tokens);
  const gt = (i: TabItem) => groupTotals.get(i.group ?? "") ?? 0;
  const sorted = def.grouped
    ? items.toSorted(
        (a, b) =>
          gt(b) - gt(a) ||
          (a.group ?? "").localeCompare(b.group ?? "") ||
          Number(b.lead ?? false) - Number(a.lead ?? false) ||
          b.tokens - a.tokens,
      )
    : items.toSorted((a, b) => b.tokens - a.tokens);
  return {
    id: def.id,
    label: def.label,
    total,
    estimated: items.some((i) => i.estimated),
    grouped: def.grouped,
    items: sorted.map((i, n) => ({ ...i, key: `${def.id}:${n}` })),
    groupTotals,
  };
}

/** Builds the Show all text tabs in fixed order from the startup pieces and the breakdown's token counts (keyed scope, NUL, label); tabs with no items are omitted. A tab's total is the sum of the counted pieces routed to it (an estimate for uncounted ones), not of its rounded rows. */
export function buildTabs(pieces: OutputPiece[], tokens: ReadonlyMap<string, number>): Tab[] {
  const system = systemItem(pieces, tokens);
  const byTab = new Map<TabId, { items: TabItem[]; total: number }>([
    ["system", { items: system, total: sumOf(system) }],
  ]);
  const servers = serversOf(pieces);
  for (const p of pieces)
    for (const r of route(p, tokens, servers)) {
      const cur = byTab.get(r.tab) ?? { items: [], total: 0 };
      byTab.set(r.tab, { items: [...cur.items, ...r.items], total: cur.total + r.total });
    }
  return TABS.flatMap((def) => {
    const entry = byTab.get(def.id);
    return entry && entry.items.length > 0 ? [finish(def, entry.items, entry.total)] : [];
  });
}

/** Returns the tab's items whose name or source contains the query, ignoring case; an empty query returns all of them. */
export function filterItems(tab: Tab, query: string): TabItem[] {
  const q = query.trim().toLowerCase();
  if (q === "") return tab.items;
  return tab.items.filter((i) => `${i.name} ${i.source}`.toLowerCase().includes(q));
}
