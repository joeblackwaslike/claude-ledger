const CLASSES: Record<string, string[]> = {
  git: ["git"],
  gh: ["gh"],
  bd: ["bd"],
  test: ["pytest", "vitest", "jest"],
  build: ["tsc", "make", "cargo", "biome", "ruff", "mypy"],
  search: ["rg", "grep", "find", "fd", "ag"],
  read: ["cat", "head", "tail", "ls", "wc", "jq", "sed", "awk", "less", "stat"],
  install: ["npm", "pnpm", "yarn", "pip", "uv", "brew"],
};

const BY_COMMAND = new Map(
  Object.entries(CLASSES).flatMap(([cls, cmds]) => cmds.map((c) => [c, cls] as const)),
);

const RUNNERS = new Set(["bun", "pnpm", "npm", "yarn", "npx", "bunx", "uv"]);
const SUBCOMMAND_CLASS: Record<string, string> = {
  test: "test",
  build: "build",
  lint: "build",
  check: "build",
  install: "install",
  add: "install",
  i: "install",
};

export function bashClass(command: string): string {
  const stripped = command
    .trim()
    .replace(/^(?:cd\s+\S+\s*&&\s*)+/, "")
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "");
  const [first, second] = stripped.split(/\s+/);
  if (!first) return "other";
  if (RUNNERS.has(first) && second && SUBCOMMAND_CLASS[second]) {
    return SUBCOMMAND_CLASS[second];
  }
  return BY_COMMAND.get(first) ?? "other";
}
