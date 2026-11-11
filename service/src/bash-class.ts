const CLASSES: Record<string, string[]> = {
  git: ["git"],
  gh: ["gh"],
  bd: ["bd"],
  test: ["pytest", "vitest", "jest", "playwright"],
  build: ["tsc", "make", "cargo", "biome", "ruff", "mypy", "eslint", "vite", "esbuild"],
  search: ["rg", "grep", "find", "fd", "ag"],
  read: ["cat", "head", "tail", "ls", "wc", "jq", "sed", "awk", "less", "stat"],
  install: ["pip", "brew"],
};

const BY_COMMAND = new Map(
  Object.entries(CLASSES).flatMap(([cls, cmds]) => cmds.map((c) => [c, cls] as const)),
);

const RUNNERS = new Set(["bun", "pnpm", "npm", "yarn", "uv"]);
const EXECUTORS = new Set(["bunx", "npx", "pnpx"]);
const INSTALL_SUBS = new Set(["install", "add", "i", "ci", "sync"]);
const SCRIPT_CLASS: Record<string, string> = {
  test: "test",
  build: "build",
  lint: "build",
  check: "build",
  typecheck: "build",
  dev: "build",
  start: "build",
};
const CARGO_SUBS: Record<string, string> = { test: "test", install: "install" };
const MAKE_TARGETS: Record<string, string> = { test: "test", check: "test" };

const WRAPPERS = new Set(["time", "sudo", "env", "nice", "nohup", "command"]);

const LEADING =
  /^(?:\(\s*|(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)|(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+))+/;

function classify(tokens: string[]): string {
  const [first = "", second, third] = tokens;
  const name = first.split("/").pop() ?? "";
  if (name === "make") return (second && MAKE_TARGETS[second]) || "build";
  if (name === "cargo") return (second && CARGO_SUBS[second]) || "build";
  if (EXECUTORS.has(name) && second) return classify(tokens.slice(1));
  if (RUNNERS.has(name)) {
    if (name === "uv" && second === "run" && third) return classify(tokens.slice(2));
    if (second === "run" && third) return SCRIPT_CLASS[third] ?? classify(tokens.slice(2));
    if (second && SCRIPT_CLASS[second] && name !== "uv") return SCRIPT_CLASS[second];
    if (second && INSTALL_SUBS.has(second)) return "install";
    return "other";
  }
  return BY_COMMAND.get(name) ?? "other";
}

export function bashClass(command: string): string {
  let rest = command.trim();
  for (let prev = ""; prev !== rest; ) {
    prev = rest;
    rest = rest.replace(LEADING, "");
    const [head = ""] = rest.split(/\s+/);
    if (WRAPPERS.has(head)) rest = rest.slice(head.length).trimStart();
  }
  const firstSegment = rest.split(/\s*(?:\||&&|;)\s*/)[0] ?? "";
  const tokens = firstSegment.split(/\s+/).filter(Boolean);
  return tokens.length ? classify(tokens) : "other";
}
