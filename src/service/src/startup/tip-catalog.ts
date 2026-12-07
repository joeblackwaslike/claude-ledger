import deniableTools from "./deniable-tools.json";
import { type HookRecord, pluginOfHook } from "./hooks";
import type { OutputPiece } from "./output";
import { effective, type Scope, type SettingsFile } from "./settings";

export type TipChange =
  | { op: "set"; keyPath: string[]; value: unknown }
  | { op: "append"; keyPath: string[]; value: string }
  | { op: "removeHook"; event: string; command: string }
  | { op: "info" };

export type Tip = {
  id: string;
  title: string;
  removes: string;
  warning?: string;
  docUrl: string;
  verifiedVersion: "2.1.337";
  scopes: ("user" | "local")[];
};

export type CatalogInput = {
  pieces: OutputPiece[];
  hooks: Map<string, HookRecord>;
  files: SettingsFile[];
  home: string;
  configDir?: string;
  pluginHooks: Map<string, string>;
};

export type Candidate = {
  tip: Tip;
  change: TipChange;
  rows: string[];
  whole: boolean;
  check?: { key: string; value?: unknown; valid?: (value: unknown) => boolean };
  atMost?: boolean;
  alsoDone?: unknown[];
  locations?: { scope: Scope | "plugin"; applicable: boolean }[];
};

const DOCS = "https://code.claude.com/docs/en";
const PROTECTED_TOOLS = new Set(["Bash", "Read", "Edit", "Write"]);
const PLUGIN_PREFIX = "plugin · ";
const GLOB_CHARS = /[*?[\]{}]/;
const DENIABLE_TOOLS = new Set<string>(deniableTools);
const TIP_ID = /^[A-Za-z0-9][A-Za-z0-9@._:-]{0,255}$/;
const SKILL_NAME = /^[A-Za-z0-9:._@-]{1,128}$/;
const PLUGIN_ID = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$/;
const MANAGED_INSTRUCTIONS = ["/Library/Application Support/ClaudeCode/", "/etc/claude-code/"];

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function make(
  id: string,
  page: string,
  fields: Pick<Tip, "title" | "removes"> & { warning?: string },
  rest: Omit<Candidate, "tip"> & { scopes?: Tip["scopes"] },
): Candidate {
  const { scopes: wanted = ["user", "local"], ...candidate } = rest;
  const scopes = TIP_ID.test(id) ? wanted : [];
  const tip: Tip = { id, docUrl: `${DOCS}/${page}`, verifiedVersion: "2.1.337", scopes, ...fields };
  return { tip, ...candidate };
}

const setting = (keyPath: string[], value: unknown): TipChange => ({ op: "set", keyPath, value });

const labelsOf = (pieces: OutputPiece[], group: OutputPiece["group"]) =>
  pieces.filter((p) => p.group === group).map((p) => p.label);

const present = (all: string[], wanted: string[]) => wanted.filter((l) => all.includes(l));

type EnvTip = {
  id: string;
  name: string;
  value: string;
  tools: string[];
  whole: boolean;
  title: string;
  removes: string;
  warning?: string;
};

const TOOL_ENV_TIPS: EnvTip[] = [
  {
    id: "env-disable-web-fetch",
    name: "CLAUDE_CODE_DISABLE_WEB_FETCH",
    value: "1",
    tools: ["WebFetch"],
    whole: true,
    title: "Turn off WebFetch with an environment variable",
    removes: "The WebFetch tool definition. An alternative to denying the tool.",
  },
  {
    id: "env-disable-cron",
    name: "CLAUDE_CODE_DISABLE_CRON",
    value: "1",
    tools: ["CronCreate", "CronDelete", "CronList"],
    whole: true,
    title: "Turn off scheduled tasks",
    removes: "The cron tool definitions.",
    warning: "The /loop skill stops working and already scheduled tasks stop firing.",
  },
  {
    id: "env-disable-workflows",
    name: "CLAUDE_CODE_DISABLE_WORKFLOWS",
    value: "1",
    tools: ["Workflow"],
    whole: true,
    title: "Turn off workflows",
    removes: "The Workflow tool definition.",
  },
  {
    id: "env-disable-artifact",
    name: "CLAUDE_CODE_DISABLE_ARTIFACT",
    value: "1",
    tools: ["Artifact"],
    whole: true,
    title: "Turn off the Artifact tool",
    removes: "The Artifact tool definition.",
  },
  {
    id: "env-disable-background-tasks",
    name: "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
    value: "1",
    tools: ["Bash", "Agent"],
    whole: false,
    title: "Turn off background tasks",
    removes: "The run_in_background parameter from the Bash and Agent tool definitions.",
    warning: "Ctrl+B and background runs of forked skills stop working.",
  },
];

const PROMPT_ENV_TIPS: Omit<EnvTip, "tools" | "whole">[] = [
  {
    id: "simple-system-prompt",
    name: "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT",
    value: "1",
    title: "Use the short system prompt",
    removes: "Part of the system prompt, with abbreviated tool descriptions.",
    warning: "Newer models already get the short prompt by default, so this may save nothing.",
  },
  {
    id: "attribution-header",
    name: "CLAUDE_CODE_ATTRIBUTION_HEADER",
    value: "0",
    title: "Drop the attribution header",
    removes: "A small block at the start of the system prompt.",
  },
  {
    id: "disable-cfc-prompt",
    name: "CLAUDE_CODE_DISABLE_CFC_PROMPT",
    value: "1",
    title: "Drop the Claude in Chrome guidance",
    removes: "The Chrome section of the system prompt.",
  },
];

function envTip(e: Pick<EnvTip, "name" | "value" | "title" | "removes" | "warning">) {
  return {
    fields: { title: e.title, removes: e.removes, ...(e.warning ? { warning: e.warning } : {}) },
    change: setting(["env", e.name], e.value),
  };
}

function toolTips(pieces: OutputPiece[]): Candidate[] {
  const tools = labelsOf(pieces, "Tool definitions");
  const out: Candidate[] = [];
  for (const name of tools) {
    if (PROTECTED_TOOLS.has(name) || name.startsWith("mcp__")) continue;
    const warning =
      name === "Agent" ? "Turns off every subagent, built-in and your own." : undefined;
    out.push(
      make(
        `deny-tool-${name}`,
        "permissions",
        {
          title: `Deny the ${name} tool`,
          removes: `The ${name} tool definition.`,
          ...(warning ? { warning } : {}),
        },
        {
          change: { op: "append", keyPath: ["permissions", "deny"], value: name },
          rows: [name],
          whole: true,
          ...(DENIABLE_TOOLS.has(name) ? {} : { scopes: [] }),
        },
      ),
    );
  }
  for (const e of TOOL_ENV_TIPS) {
    const rows = present(tools, e.tools);
    if (rows.length === 0) continue;
    const t = envTip(e);
    out.push(make(e.id, "env-vars", t.fields, { change: t.change, rows, whole: e.whole }));
  }
  return out;
}

function systemTips(pieces: OutputPiece[]): Candidate[] {
  const rows = labelsOf(pieces, "System prompt");
  if (rows.length === 0) return [];
  const out: Candidate[] = [
    make(
      "include-git-instructions",
      "settings",
      {
        title: "Turn off built-in git instructions",
        removes: "Part of the system prompt: commit and pull request instructions.",
        warning: "Also removes the git status snapshot.",
      },
      { change: setting(["includeGitInstructions"], false), rows, whole: false },
    ),
  ];
  for (const e of PROMPT_ENV_TIPS) {
    const t = envTip(e);
    out.push(make(e.id, "env-vars", t.fields, { change: t.change, rows, whole: false }));
  }
  return out;
}

const SKILL_ENTRY = /^- ([\w.@-]+)(?:: |$)/;

function skillNames(text: string): string[] {
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    const name = SKILL_ENTRY.exec(line)?.[1];
    if (name && !name.startsWith(".")) names.add(name);
  }
  return [...names];
}

function pluginKey(files: SettingsFile[], prefix: string): string | "ambiguous" | null {
  const marker = `enabledPlugins.${prefix}@`;
  const ids = new Set<string>();
  for (const f of files)
    for (const key of Object.keys(f.values))
      if (key.startsWith(marker)) ids.add(key.slice("enabledPlugins.".length));
  const enabled = [...ids].filter(
    (id) => effective(files, `enabledPlugins.${id}`)?.value !== false,
  );
  if (enabled.length > 1) return "ambiguous";
  return enabled[0] ?? [...ids][0] ?? null;
}

const PLUGIN_WARNING = "Turns off the whole plugin: its skills, agents, hooks and MCP servers.";

function pluginOff(id: string, plugin: string, rows: string[]): Candidate {
  return make(
    id,
    "plugins",
    {
      title: `Turn off plugin ${plugin}`,
      removes: "Everything the plugin adds at startup.",
      warning: PLUGIN_WARNING,
    },
    {
      change: setting(["enabledPlugins", plugin], false),
      rows,
      whole: true,
      ...(PLUGIN_ID.test(plugin) ? {} : { scopes: [] }),
    },
  );
}

function ambiguousPlugin(name: string, rows: string[]): Candidate {
  return make(
    `plugin-off-${name}`,
    "plugins",
    {
      title: `Turn off plugin ${name}`,
      removes: "Everything the plugin adds at startup.",
      warning:
        "More than one enabled plugin has this name, so Claude Ledger can't pick one. Use /plugin.",
    },
    { change: { op: "info" }, rows, whole: true, scopes: [] },
  );
}

function listingTips(pieces: OutputPiece[], files: SettingsFile[]): Candidate[] {
  const labels = pieces.map((p) => p.label);
  const out: Candidate[] = [];
  if (labels.includes("Skill listing")) {
    out.push(
      make(
        "skill-listing-budget",
        "settings",
        {
          title: "Shrink the skill listing budget",
          removes: "Descriptions of the least-used skills.",
          warning: "Claude is less likely to pick those skills on its own.",
        },
        {
          change: setting(["skillListingBudgetFraction"], 0.005),
          rows: ["Skill listing"],
          whole: false,
          atMost: true,
        },
      ),
      make(
        "skill-listing-desc-chars",
        "settings",
        {
          title: "Shorten skill descriptions in the listing",
          removes: "Characters past the cap in each skill description.",
        },
        {
          change: setting(["skillListingMaxDescChars"], 512),
          rows: ["Skill listing"],
          whole: false,
          atMost: true,
        },
      ),
    );
  }
  if (labels.includes("Agent listing")) {
    const t = envTip({
      name: "CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS",
      value: "1",
      title: "Turn off the built-in Explore and Plan agents",
      removes: "The Explore and Plan entries in the agent listing.",
    });
    out.push(
      make("explore-plan-agents", "env-vars", t.fields, {
        change: t.change,
        rows: ["Agent listing"],
        whole: false,
      }),
    );
  }
  const seen = new Set<string>();
  for (const p of pieces) {
    if (p.group !== "Listings" || p.hash !== null) continue;
    if (p.label.startsWith(PLUGIN_PREFIX)) {
      const name = p.label.slice(PLUGIN_PREFIX.length);
      const plugin = pluginKey(files, name);
      if (plugin === "ambiguous") {
        out.push(ambiguousPlugin(name, [p.label]));
      } else if (plugin && !seen.has(plugin)) {
        seen.add(plugin);
        out.push(pluginOff(`plugin-off-${plugin}`, plugin, [p.label]));
      }
      continue;
    }
    for (const name of skillNames(p.text)) {
      if (seen.has(`skill-${name}`)) continue;
      seen.add(`skill-${name}`);
      const fit = SKILL_NAME.test(name) ? {} : { scopes: [] };
      out.push(
        make(
          `skill-off-${name}`,
          "skills",
          {
            title: `Hide the skill ${name}`,
            removes: `The ${name} entry in the ${p.label} listing.`,
          },
          {
            change: setting(["skillOverrides", name], "off"),
            rows: [p.label],
            whole: false,
            ...fit,
          },
        ),
        make(
          `skill-name-only-${name}`,
          "skills",
          {
            title: `Keep ${name}, drop its description`,
            removes: `The description of ${name} in the ${p.label} listing.`,
          },
          {
            change: setting(["skillOverrides", name], "name-only"),
            rows: [p.label],
            whole: false,
            alsoDone: ["off"],
            ...fit,
          },
        ),
      );
    }
  }
  return out;
}

const MCP_TOOL = /^mcp__(.+?)__/;

function isPositiveInteger(v: unknown): boolean {
  if (typeof v === "number") return Number.isInteger(v) && v > 0;
  return typeof v === "string" && /^\d+$/.test(v) && Number(v) > 0;
}

function mcpTips(pieces: OutputPiece[]): Candidate[] {
  const servers = new Map<string, string[]>();
  for (const label of labelsOf(pieces, "Tool definitions")) {
    const server = MCP_TOOL.exec(label)?.[1];
    if (server) servers.set(server, [...(servers.get(server) ?? []), label]);
  }
  const out: Candidate[] = [];
  const connectors: string[] = [];
  for (const [server, rows] of servers) {
    if (/^claude_ai_/i.test(server)) connectors.push(...rows);
    else if (!server.startsWith("plugin_"))
      out.push(
        make(
          `mcpjson-off-${server}`,
          "mcp",
          {
            title: `Reject the MCP server ${server}`,
            removes: "The server's tool definitions.",
            warning:
              "Only works for servers from the project's .mcp.json. For servers from ~/.claude.json or a plugin, use /mcp.",
          },
          {
            change: { op: "append", keyPath: ["disabledMcpjsonServers"], value: server },
            rows,
            whole: true,
          },
        ),
      );
  }
  if (connectors.length > 0)
    out.push(
      make(
        "claude-ai-connectors",
        "mcp",
        {
          title: "Turn off claude.ai connectors",
          removes: "The tool definitions of every claude.ai connector.",
        },
        { change: setting(["disableClaudeAiConnectors"], true), rows: connectors, whole: true },
      ),
    );
  const info = present(
    pieces.map((p) => p.label),
    ["Deferred tool list", "MCP server instructions"],
  );
  if (info.length > 0)
    out.push(
      make(
        "mcp-description-length",
        "env-vars",
        {
          title: "Cap MCP descriptions",
          removes: "Part of MCP tool descriptions and server instructions.",
          warning:
            "Set CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH to a character count in your shell or settings env; pick a number that suits you.",
        },
        {
          change: { op: "info" },
          rows: info,
          whole: false,
          check: { key: "env.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH", valid: isPositiveInteger },
          scopes: [],
        },
      ),
    );
  return out;
}

function instructionPath(label: string, home: string): string | null {
  if (MANAGED_INSTRUCTIONS.some((m) => label.startsWith(m))) return null;
  const path = label.startsWith("~/") ? `${home}${label.slice(1)}` : label;
  if (!path.startsWith("/") || GLOB_CHARS.test(path)) return null;
  return path;
}

function isAutoMemory(label: string, home: string, configDir: string): boolean {
  const path = label.startsWith("~/") ? `${home}${label.slice(1)}` : label;
  const prefix = `${configDir}/projects/`;
  if (!path.startsWith(prefix)) return false;
  const [slug, dir, file, ...rest] = path.slice(prefix.length).split("/");
  return !!slug && slug !== ".." && dir === "memory" && file === "MEMORY.md" && rest.length === 0;
}

function memoryTips(pieces: OutputPiece[], home: string, configDir: string): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const label of labelsOf(pieces, "Instructions")) {
    if (isAutoMemory(label, home, configDir)) {
      if (!seen.has("auto-memory")) {
        seen.add("auto-memory");
        out.push(
          make(
            "auto-memory",
            "memory",
            { title: "Turn off auto memory", removes: "The MEMORY.md index loaded at startup." },
            { change: setting(["autoMemoryEnabled"], false), rows: [label], whole: true },
          ),
        );
      }
      continue;
    }
    const path = instructionPath(label, home);
    const id = `claude-md-exclude-${slug(label)}`;
    if (!path || seen.has(id)) continue;
    seen.add(id);
    out.push(
      make(
        id,
        "memory",
        {
          title: `Stop loading ${label}`,
          removes: "This instruction file.",
          warning: "Claude stops reading this file in every session that would load it.",
        },
        {
          change: { op: "append", keyPath: ["claudeMdExcludes"], value: path },
          rows: [label],
          whole: true,
          scopes: [],
        },
      ),
    );
  }
  return out;
}

export function hookEntryLocations(
  files: SettingsFile[],
  event: string,
  command: string,
): { scope: Scope; applicable: boolean }[] {
  if (command === "") return [];
  const out: { scope: Scope; applicable: boolean }[] = [];
  for (const scope of ["managed", "user", "local", "project"] as const) {
    const f = files.find((x) => x.scope === scope);
    const hooks = f?.state === "ok" && Array.isArray(f.values.hooks) ? f.values.hooks : [];
    const copies = hooks.filter(
      (h: { event?: unknown; command?: unknown }) => h.event === event && h.command === command,
    ).length;
    if (copies === 0) continue;
    const applicable =
      copies === 1 && (scope === "user" || (scope === "local" && !f?.symlink && !f?.parentSymlink));
    out.push({ scope, applicable });
  }
  return out;
}

function hookTips(input: CatalogInput): Candidate[] {
  const out: Candidate[] = [];
  const unresolved: string[] = [];
  for (const label of labelsOf(input.pieces, "Hook output")) {
    const record = input.hooks.get(label);
    if (!record) {
      unresolved.push(label);
      continue;
    }
    const fileLocations = hookEntryLocations(input.files, record.event, record.command);
    const plugin = pluginOfHook(input.pluginHooks, record);
    if (fileLocations.length > 0) {
      const locations = plugin
        ? [...fileLocations, { scope: "plugin" as const, applicable: false }]
        : fileLocations;
      const scopes = locations.flatMap((l) =>
        l.applicable && (l.scope === "user" || l.scope === "local") ? [l.scope] : [],
      );
      out.push(
        make(
          `hook-remove-${slug(label)}`,
          "hooks",
          {
            title: "Remove this hook",
            removes: "The output this hook adds at startup.",
            ...(locations.length > 1
              ? {
                  warning: `The row only goes away once every copy of the hook is removed${
                    plugin ? `, including the one declared by the plugin ${plugin}` : ""
                  }.`,
                }
              : {}),
          },
          {
            change: { op: "removeHook", event: record.event, command: record.command },
            rows: [label],
            whole: true,
            locations,
            scopes,
          },
        ),
      );
    } else if (plugin) out.push(pluginOff(`hook-plugin-off-${slug(label)}`, plugin, [label]));
    else unresolved.push(label);
  }
  if (unresolved.length > 0)
    out.push(
      make(
        "hooks-disable-all",
        "hooks",
        {
          title: "Turn off all hooks",
          removes:
            "Claude Ledger can't find this hook in your settings files or plugins. If you removed it, new sessions won't run it.",
          warning:
            "Turns off every hook and the custom status line. Set disableAllHooks in your settings yourself.",
        },
        {
          change: { op: "info" },
          rows: unresolved,
          whole: true,
          check: { key: "disableAllHooks", value: true },
          scopes: [],
        },
      ),
    );
  return out;
}

/** Lists every tip that applies to a session's rows, in catalog order, before any state or saving is worked out. */
export function candidates(input: CatalogInput): Candidate[] {
  return [
    ...toolTips(input.pieces),
    ...systemTips(input.pieces),
    ...listingTips(input.pieces, input.files),
    ...mcpTips(input.pieces),
    ...memoryTips(input.pieces, input.home, input.configDir ?? `${input.home}/.claude`),
    ...hookTips(input),
  ];
}
