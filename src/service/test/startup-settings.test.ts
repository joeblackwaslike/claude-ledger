import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planFor } from "../src/startup/plan";
import {
  effective,
  hasEntry,
  projectRoot,
  readSettings,
  sha256Hex,
  TIP_KEYS,
} from "../src/startup/settings";

let dir: string;
let configDir: string;
let root: string;
let managedPath: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ql-settings-")));
  configDir = join(dir, "config");
  root = join(dir, "repo");
  managedPath = join(dir, "managed", "managed-settings.json");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(join(root, ".claude"), { recursive: true });
  mkdirSync(join(dir, "managed"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const paths = () => ({ configDir, root, managedPath });
const put = (path: string, v: unknown) => writeFileSync(path, JSON.stringify(v));
const user = () => join(configDir, "settings.json");
const local = () => join(root, ".claude", "settings.local.json");
const project = () => join(root, ".claude", "settings.json");

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
function git(cwd: string, ...args: string[]) {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { env: gitEnv });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

describe("readSettings", () => {
  test("ignores a literal top-level key that contains a dot", async () => {
    put(user(), {
      "permissions.deny": ["WebFetch"],
      "env.CLAUDE_CODE_DISABLE_CRON": "1",
      "skillOverrides.alpha": "off",
      "enabledPlugins.a@b": false,
    });
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.values).toEqual({});
  });

  test("still reads the real nested forms and dotted skill names", async () => {
    put(user(), {
      permissions: { deny: ["WebFetch"] },
      env: { CLAUDE_CODE_DISABLE_CRON: "1" },
      skillOverrides: { "plugin.alpha": "off" },
    });
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.values["permissions.deny"]).toEqual(["WebFetch"]);
    expect(u?.values["env.CLAUDE_CODE_DISABLE_CRON"]).toBe("1");
    expect(u?.values["skillOverrides.plugin.alpha"]).toBe("off");
  });

  test("keeps only allowlisted keys", async () => {
    put(user(), {
      env: { ANTHROPIC_API_KEY: "sk-SECRET_9q", CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: "1" },
      apiKeyHelper: "x",
      model: "opus",
      skillOverrides: { foo: "off" },
      enabledPlugins: { "a@b": false },
    });
    const files = await readSettings(paths());
    const json = JSON.stringify(files);
    expect(json).not.toContain("sk-SECRET_9q");
    expect(json).not.toContain("apiKeyHelper");
    expect(json).not.toContain("opus");
    const u = files.find((f) => f.scope === "user");
    expect(u?.values["env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT"]).toBe("1");
    expect(u?.values["skillOverrides.foo"]).toBe("off");
    expect(u?.values["enabledPlugins.a@b"]).toBe(false);
  });

  test("orders files managed, local, project, user", async () => {
    const files = await readSettings(paths());
    expect(files.map((f) => f.scope)).toEqual(["managed", "local", "project", "user"]);
  });

  test("applies precedence managed > local > project > user", async () => {
    put(user(), { includeGitInstructions: true });
    put(project(), { includeGitInstructions: "project" });
    put(local(), { includeGitInstructions: false });
    let files = await readSettings(paths());
    expect(effective(files, "includeGitInstructions")).toEqual({ value: false, scope: "local" });
    put(managedPath, { includeGitInstructions: "managed" });
    files = await readSettings(paths());
    expect(effective(files, "includeGitInstructions")).toEqual({
      value: "managed",
      scope: "managed",
    });
    expect(effective(files, "autoMemoryEnabled")).toBeNull();
  });

  test("merges arrays across files", async () => {
    put(user(), { permissions: { deny: ["WebFetch"], allow: ["Bash"] } });
    put(local(), { permissions: { deny: ["Task(x)"] } });
    const files = await readSettings(paths());
    expect(hasEntry(files, "permissions.deny", "WebFetch")).toEqual(["user"]);
    expect(hasEntry(files, "permissions.deny", "Task(x)")).toEqual(["local"]);
    expect(hasEntry(files, "permissions.deny", "nope")).toEqual([]);
    expect(JSON.stringify(files)).not.toContain("Bash");
  });

  test("reports invalid JSON without throwing", async () => {
    writeFileSync(user(), "{ nope");
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.state).toBe("invalid");
    expect(u?.values).toEqual({});
  });

  test("keeps only scalar leaves under prefix keys", async () => {
    put(user(), {
      skillOverrides: { a: "off", nested: { b: "off" }, list: ["x"] },
      enabledPlugins: { "p@m": false, "q@m": { deep: true } },
    });
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.values).toEqual({ "skillOverrides.a": "off", "enabledPlugins.p@m": false });
  });

  test("looks up own keys only", async () => {
    put(user(), { includeGitInstructions: false });
    const files = await readSettings(paths());
    expect(effective(files, "toString")).toBeNull();
    expect(effective(files, "constructor")).toBeNull();
    expect(hasEntry(files, "constructor", "x")).toEqual([]);
  });

  test("reports a read error other than a missing file as invalid", async () => {
    mkdirSync(user());
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.state).toBe("invalid");
  });

  test("records the modification time of an existing file", async () => {
    put(user(), {});
    const files = await readSettings(paths());
    expect(files.find((f) => f.scope === "user")?.mtimeMs).toBeGreaterThan(0);
    expect(files.find((f) => f.scope === "project")?.mtimeMs).toBeNull();
  });

  test("records wrong-typed parents by name without their values", async () => {
    put(user(), { permissions: "SECRET-x", env: 5, hooks: [], skillOverrides: { a: "off" } });
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.blocked).toEqual(["hooks", "env", "permissions"]);
    expect(u?.values.hooks).toEqual([]);
    expect(JSON.stringify(u)).not.toContain("SECRET-x");
    const l = (await readSettings(paths())).find((f) => f.scope === "local");
    expect(l?.blocked).toEqual([]);
  });

  test("records object and array leaves under prefixed keys by path without their payload", async () => {
    put(user(), {
      skillOverrides: { alpha: ["PAYLOAD-a"], beta: "off", gamma: { x: "PAYLOAD-g" } },
      enabledPlugins: { "t@m": [] },
    });
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.blockedLeaves).toEqual([
      "skillOverrides.alpha",
      "skillOverrides.gamma",
      "enabledPlugins.t@m",
    ]);
    expect(u?.values["skillOverrides.beta"]).toBe("off");
    expect(JSON.stringify(u)).not.toContain("PAYLOAD");
  });

  test("reports a missing file", async () => {
    const u = (await readSettings(paths())).find((f) => f.scope === "project");
    expect(u?.state).toBe("missing");
    expect(u?.symlink).toBe(false);
  });

  test("reports a symlink to a directory as invalid without reading it", async () => {
    const target = join(dir, "a-directory");
    mkdirSync(target);
    symlinkSync(target, user());
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.state).toBe("invalid");
    expect(u?.symlink).toBe(true);
  });

  test("reports a FIFO as invalid without hanging", async () => {
    const made = Bun.spawnSync(["mkfifo", user()]);
    if (made.exitCode !== 0) return;
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.state).toBe("invalid");
  });

  test("reports a settings file over 1 MiB as invalid and reads one at the cap", async () => {
    writeFileSync(user(), `{"autoMemoryEnabled":false}${" ".repeat(1_048_576)}`);
    const over = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(over?.state).toBe("invalid");
    const body = '{"autoMemoryEnabled":false}';
    writeFileSync(user(), body + " ".repeat(1_048_576 - body.length));
    const atCap = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(atCap?.state).toBe("ok");
  });

  test("flags a symlinked settings file", async () => {
    const real = join(dir, "real.json");
    put(real, { autoMemoryEnabled: false });
    symlinkSync(real, user());
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.symlink).toBe(true);
    expect(u?.state).toBe("ok");
    expect(u?.values.autoMemoryEnabled).toBe(false);
  });

  test("flags a symlinked parent folder", async () => {
    const realClaude = join(dir, "real-claude");
    mkdirSync(realClaude);
    put(join(realClaude, "settings.local.json"), { autoMemoryEnabled: false });
    rmSync(join(root, ".claude"), { recursive: true });
    symlinkSync(realClaude, join(root, ".claude"));
    const l = (await readSettings(paths())).find((f) => f.scope === "local");
    expect(l?.parentSymlink).toBe(true);
    expect(l?.symlink).toBe(false);
  });

  test("reduces hooks to event, matcher and command", async () => {
    put(user(), {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo hi", timeout: 5 }] }],
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              { type: "command", command: "lint.sh" },
              { type: "prompt", prompt: "secret prompt" },
            ],
          },
        ],
      },
    });
    const u = (await readSettings(paths())).find((f) => f.scope === "user");
    expect(u?.values.hooks).toEqual([
      { event: "SessionStart", matcher: "", command: "echo hi" },
      { event: "PreToolUse", matcher: "Bash", command: "lint.sh" },
    ]);
    expect(JSON.stringify(u)).not.toContain("secret prompt");
  });
});

describe("TIP_KEYS", () => {
  test("lists the env names as env.<NAME>", () => {
    expect(TIP_KEYS).toContain("env.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS");
    expect(TIP_KEYS).toContain("skillOverrides.*");
  });
});

describe("sha256Hex", () => {
  test("hashes bytes", () => {
    expect(sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("projectRoot", () => {
  test("resolves the main checkout from a worktree and a subfolder", async () => {
    const main = join(dir, "main");
    mkdirSync(join(main, "sub"), { recursive: true });
    git(main, "init", "-q");
    writeFileSync(join(main, "a.txt"), "a");
    git(main, "add", "a.txt");
    git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
    const wt = join(dir, "wt");
    git(main, "worktree", "add", "-q", wt, "-b", "feat");
    mkdirSync(join(wt, "sub"), { recursive: true });
    expect(await projectRoot(join(main, "sub"))).toBe(main);
    expect(await projectRoot(join(wt, "sub"))).toBe(main);
  });

  test("returns an unquoted path for a folder with a space and a non-ASCII character", async () => {
    const main = join(dir, "proj é");
    mkdirSync(join(main, "sub"), { recursive: true });
    git(main, "init", "-q");
    writeFileSync(join(main, "a.txt"), "a");
    git(main, "add", "a.txt");
    git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
    const wt = join(dir, "wt é");
    git(main, "worktree", "add", "-q", wt, "-b", "feat-u");
    expect(await projectRoot(join(main, "sub"))).toBe(main);
    expect(await projectRoot(wt)).toBe(main);
  });

  test("returns the whole path when the folder name contains a newline", async () => {
    const main = join(dir, "proj\nnl");
    mkdirSync(main, { recursive: true });
    git(main, "init", "-q");
    expect(await projectRoot(main)).toBe(main);
  });

  test("falls back to cwd outside a repo", async () => {
    const plain = join(dir, "plain");
    mkdirSync(plain);
    expect(await projectRoot(plain)).toBe(plain);
    expect(await projectRoot(join(dir, "does-not-exist"))).toBe(join(dir, "does-not-exist"));
  });
});

describe("git hardening", () => {
  const FLAGS = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.untrackedCache=false",
    "-c",
    "core.hooksPath=/dev/null",
  ];
  let savedPath: string | undefined;

  function fakeGit(): string {
    const bin = join(dir, "bin");
    const log = join(dir, "git-calls.log");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\necho "$GIT_OPTIONAL_LOCKS|$*" >> "${log}"\nexit 1\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath}`;
    return log;
  }
  afterEach(() => {
    if (savedPath !== undefined) process.env.PATH = savedPath;
    savedPath = undefined;
  });

  test("projectRoot runs git with fsmonitor, untracked cache and hooks off", async () => {
    const log = fakeGit();
    await projectRoot(join(dir, "anywhere"));
    const line = readFileSync(log, "utf8").trim();
    expect(line).toBe(
      `0|${FLAGS.join(" ")} -C ${join(dir, "anywhere")} worktree list --porcelain -z`,
    );
  });

  test("the plan's check-ignore runs git with the same hardening", async () => {
    const log = fakeGit();
    await planFor({
      pieces: [
        { group: "Tool definitions", label: "WebFetch", hash: "h", text: "x", stale: false },
      ],
      hooks: new Map(),
      pluginHooks: new Map(),
      files: await readSettings(paths()),
      tokens: new Map(),
      home: dir,
      sessionStart: "2026-12-01T10:00:00.000Z",
      tipId: "deny-tool-WebFetch",
      scope: "local",
      configDir,
      root,
      sessionCwd: root,
    });
    const line = readFileSync(log, "utf8").trim();
    expect(line.startsWith(`0|${FLAGS.join(" ")} -C ${root} check-ignore -q`)).toBe(true);
  });
});
