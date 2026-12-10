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
import type { HookRecord } from "../src/startup/hooks";
import type { OutputPiece } from "../src/startup/output";
import { type Plan, type PlanError, planFor } from "../src/startup/plan";
import { projectRoot, readSettings, sha256Hex } from "../src/startup/settings";
import type { TipsInput } from "../src/startup/tips";

let dir: string;
let configDir: string;
let managedPath: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "ql-plan-")));
  configDir = join(dir, "config");
  managedPath = join(dir, "managed.json");
  mkdirSync(configDir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
function git(cwd: string, ...args: string[]) {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { env: gitEnv });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

function repo(name: string): string {
  const main = join(dir, name);
  mkdirSync(main, { recursive: true });
  git(main, "init", "-q");
  git(main, "config", "core.excludesFile", "/dev/null");
  writeFileSync(join(main, "a.txt"), "a");
  git(main, "add", "a.txt");
  git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  return main;
}

const piece = (group: OutputPiece["group"], label: string): OutputPiece => ({
  group,
  label,
  hash: `h-${label}`,
  text: "x",
  stale: false,
});

async function inputFor(
  cwd: string,
  pieces: OutputPiece[],
  extra: Partial<TipsInput> = {},
): Promise<{ input: TipsInput; root: string }> {
  const root = await projectRoot(cwd);
  const files = await readSettings({ configDir, root, managedPath });
  return {
    root,
    input: {
      pieces,
      hooks: new Map(),
      pluginHooks: new Map(),
      files,
      tokens: new Map([["WebFetch", 250]]),
      home: join(dir, "home"),
      sessionStart: "2026-12-01T10:00:00.000Z",
      ...extra,
    },
  };
}

async function plan(
  cwd: string,
  tipId: string,
  scope: "user" | "local",
  pieces: OutputPiece[] = [piece("Tool definitions", "WebFetch")],
  extra: Partial<TipsInput> = {},
): Promise<Plan | PlanError> {
  const { input, root } = await inputFor(cwd, pieces, extra);
  return planFor({ ...input, tipId, scope, configDir, root, sessionCwd: cwd });
}

describe("planFor with a file rewritten after the tips were built", () => {
  const tool = [piece("Tool definitions", "WebFetch")];
  const file = () => join(configDir, "settings.json");

  async function planAfterRewrite(before: unknown, after: string): Promise<Plan | PlanError> {
    writeFileSync(file(), JSON.stringify(before));
    const { input, root } = await inputFor(dir, tool);
    writeFileSync(file(), after);
    return planFor({
      ...input,
      tipId: "deny-tool-WebFetch",
      scope: "user",
      configDir,
      root,
      sessionCwd: dir,
    });
  }

  test("an unrelated edit gives a hash and before/after from the same new bytes", async () => {
    const body = JSON.stringify({ permissions: { deny: ["Grep"] }, theme: "dark" });
    const p = (await planAfterRewrite({ permissions: { deny: ["Grep"] } }, body)) as Plan;
    expect(p.fileHash).toBe(sha256Hex(new TextEncoder().encode(body)));
    expect(p.before).toEqual(["Grep"]);
    expect(p.after).toEqual(["Grep", "WebFetch"]);
  });

  test("an edit to the target key returns a 409 instead of a mixed plan", async () => {
    const body = JSON.stringify({ permissions: { deny: ["Grep", "Bash"] } });
    expect(await planAfterRewrite({ permissions: { deny: ["Grep"] } }, body)).toEqual({
      error: "settings changed; reload",
      status: 409,
    });
  });

  test("a parent rewritten to the wrong type returns a 409", async () => {
    expect(await planAfterRewrite({}, JSON.stringify({ permissions: "invalid" }))).toEqual({
      error: "settings changed; reload",
      status: 409,
    });
  });

  test("a file rewritten to invalid JSON returns a 409", async () => {
    expect(await planAfterRewrite({ permissions: { deny: ["Grep"] } }, "{nope")).toEqual({
      error: "settings changed; reload",
      status: 409,
    });
  });
});

describe("planFor with a local file replaced by a symlink after the snapshot", () => {
  const tool = [piece("Tool definitions", "WebFetch")];

  test("a local settings file turned into a symlink returns a 409", async () => {
    const main = repo("linked");
    mkdirSync(join(main, ".claude"));
    const local = join(main, ".claude", "settings.local.json");
    const body = JSON.stringify({ permissions: { deny: ["Grep"] } });
    writeFileSync(local, body);
    const { input, root } = await inputFor(main, tool);
    const other = join(dir, "other.json");
    writeFileSync(other, body);
    rmSync(local);
    symlinkSync(other, local);
    expect(
      await planFor({
        ...input,
        tipId: "deny-tool-WebFetch",
        scope: "local",
        configDir,
        root,
        sessionCwd: main,
      }),
    ).toEqual({ error: "settings changed; reload", status: 409 });
  });

  test("a local .claude directory turned into a symlink returns a 409", async () => {
    const main = repo("linkeddir");
    mkdirSync(join(main, ".claude"));
    const body = JSON.stringify({ permissions: { deny: ["Grep"] } });
    writeFileSync(join(main, ".claude", "settings.local.json"), body);
    const { input, root } = await inputFor(main, tool);
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "settings.local.json"), body);
    rmSync(join(main, ".claude"), { recursive: true });
    symlinkSync(elsewhere, join(main, ".claude"));
    expect(
      await planFor({
        ...input,
        tipId: "deny-tool-WebFetch",
        scope: "local",
        configDir,
        root,
        sessionCwd: main,
      }),
    ).toEqual({ error: "settings changed; reload", status: 409 });
  });
});

describe("planFor with a settings file that can't be read", () => {
  const tool = [piece("Tool definitions", "WebFetch")];
  const unreadable: PlanError = {
    error: "settings could not be read; check the file and retry",
    status: 409,
  };

  test("a directory at the settings path returns a 409, not a missing file", async () => {
    const path = join(configDir, "settings.json");
    writeFileSync(path, "{}");
    const { input, root } = await inputFor(dir, tool);
    rmSync(path);
    mkdirSync(path);
    expect(
      await planFor({
        ...input,
        tipId: "deny-tool-WebFetch",
        scope: "user",
        configDir,
        root,
        sessionCwd: dir,
      }),
    ).toEqual(unreadable);
  });

  const FIFO_SKIP = Bun.spawnSync(["which", "mkfifo"]).exitCode !== 0;

  test.skipIf(FIFO_SKIP)("a FIFO at the settings path returns a 409 without hanging", async () => {
    const path = join(configDir, "settings.json");
    writeFileSync(path, "{}");
    const { input, root } = await inputFor(dir, tool);
    rmSync(path);
    Bun.spawnSync(["mkfifo", path]);
    expect(
      await planFor({
        ...input,
        tipId: "deny-tool-WebFetch",
        scope: "user",
        configDir,
        root,
        sessionCwd: dir,
      }),
    ).toEqual(unreadable);
  });

  test("a file grown past 1 MiB after the snapshot returns a 409", async () => {
    const path = join(configDir, "settings.json");
    writeFileSync(path, "{}");
    const { input, root } = await inputFor(dir, tool);
    writeFileSync(path, JSON.stringify({ pad: "x".repeat(1_048_576) }));
    expect(
      await planFor({
        ...input,
        tipId: "deny-tool-WebFetch",
        scope: "user",
        configDir,
        root,
        sessionCwd: dir,
      }),
    ).toEqual(unreadable);
  });

  test.skipIf(process.getuid?.() === 0)(
    "a file with no read permission returns a 409",
    async () => {
      const path = join(configDir, "settings.json");
      writeFileSync(path, "{}");
      const { input, root } = await inputFor(dir, tool);
      chmodSync(path, 0o000);
      try {
        expect(
          await planFor({
            ...input,
            tipId: "deny-tool-WebFetch",
            scope: "user",
            configDir,
            root,
            sessionCwd: dir,
          }),
        ).toEqual(unreadable);
      } finally {
        chmodSync(path, 0o600);
      }
    },
  );
});

describe("planFor with a tip that is already satisfied", () => {
  const stale: PlanError = { error: "settings changed; reload", status: 409 };

  test("a name-only tip is a 409 once the skill override is off", async () => {
    writeFileSync(
      join(configDir, "settings.json"),
      JSON.stringify({ skillOverrides: { alpha: "off" } }),
    );
    const pieces = [{ ...piece("Listings", "your skills"), hash: null, text: "- alpha: a" }];
    expect(await plan(dir, "skill-name-only-alpha", "user", pieces)).toEqual(stale);
  });

  test("a description cap tip is a 409 once the cap is tighter", async () => {
    writeFileSync(
      join(configDir, "settings.json"),
      JSON.stringify({ skillListingMaxDescChars: 64 }),
    );
    const pieces = [piece("Listings", "Skill listing")];
    expect(await plan(dir, "skill-listing-desc-chars", "user", pieces)).toEqual(stale);
  });
});

describe("planFor", () => {
  test("plans a user deny with the target, change and file hash", async () => {
    const body = JSON.stringify({ permissions: { deny: ["Grep"] } });
    writeFileSync(join(configDir, "settings.json"), body);
    const p = (await plan(dir, "deny-tool-WebFetch", "user")) as Plan;
    expect(p.target).toBe(join(configDir, "settings.json"));
    expect(p.change).toEqual({ op: "append", keyPath: ["permissions", "deny"], value: "WebFetch" });
    expect(p.fileHash).toBe(sha256Hex(new TextEncoder().encode(body)));
    expect(p.before).toEqual(["Grep"]);
    expect(p.after).toEqual(["Grep", "WebFetch"]);
    expect(p.saving).toBe(250);
    expect(p.scope).toBe("user");
    expect(p.gitignored).toBeUndefined();
  });

  test("carries the session folder so the app can compare it with the target", async () => {
    const main = repo("cwd");
    const wt = join(dir, "wt-cwd");
    git(main, "worktree", "add", "-q", wt, "-b", "cwd-feat");
    const p = (await plan(wt, "deny-tool-WebFetch", "local")) as Plan;
    expect(p.sessionCwd).toBe(wt);
    expect(p.target).toBe(join(main, ".claude", "settings.local.json"));
  });

  test("lists the scopes the tip can be written to", async () => {
    const p = (await plan(dir, "deny-tool-WebFetch", "user")) as Plan;
    expect(p.scopes).toEqual(["user", "local"]);
  });

  test("fileHash is null when the file is missing", async () => {
    const p = (await plan(dir, "deny-tool-WebFetch", "user")) as Plan;
    expect(p.fileHash).toBeNull();
    expect(p.before).toBeNull();
    expect(p.after).toEqual(["WebFetch"]);
  });

  test("resolves a symlinked user file to its real path", async () => {
    const real = join(dir, "dotfiles-settings.json");
    writeFileSync(real, "{}");
    symlinkSync(real, join(configDir, "settings.json"));
    const p = (await plan(dir, "deny-tool-WebFetch", "user")) as Plan;
    expect(p.target).toBe(real);
  });

  test("local target is the main checkout's file for a worktree session", async () => {
    const main = repo("main");
    const wt = join(dir, "wt");
    git(main, "worktree", "add", "-q", wt, "-b", "feat");
    const p = (await plan(wt, "deny-tool-WebFetch", "local")) as Plan;
    expect(p.target).toBe(join(main, ".claude", "settings.local.json"));
  });

  test("reports gitignored false for a new local file in a repo that does not ignore it", async () => {
    const main = repo("open");
    const p = (await plan(main, "deny-tool-WebFetch", "local")) as Plan;
    expect(p.gitignored).toBe(false);
  });

  test("reports gitignored true when the repo ignores the file", async () => {
    const main = repo("closed");
    writeFileSync(join(main, ".gitignore"), ".claude/settings.local.json\n");
    const p = (await plan(main, "deny-tool-WebFetch", "local")) as Plan;
    expect(p.gitignored).toBe(true);
  });

  test("leaves gitignored out when the local file exists", async () => {
    const main = repo("exists");
    mkdirSync(join(main, ".claude"));
    writeFileSync(join(main, ".claude", "settings.local.json"), "{}");
    const p = (await plan(main, "deny-tool-WebFetch", "local")) as Plan;
    expect(p.gitignored).toBeUndefined();
    expect(p.fileHash).not.toBeNull();
  });

  test("plans a scalar set with the previous value", async () => {
    writeFileSync(
      join(configDir, "settings.json"),
      JSON.stringify({ includeGitInstructions: true }),
    );
    const p = (await plan(dir, "include-git-instructions", "user", [
      piece("System prompt", "System prompt · block 0"),
    ])) as Plan;
    expect(p.change).toEqual({ op: "set", keyPath: ["includeGitInstructions"], value: false });
    expect(p.before).toBe(true);
    expect(p.after).toBe(false);
    expect(p.warning).toContain("git status");
  });

  test("an info tip is a 400", async () => {
    const r = await plan(dir, "mcp-description-length", "user", [
      piece("Listings", "Deferred tool list"),
    ]);
    expect(r).toEqual({ error: "this tip has no change to apply", status: 400 });
  });

  test("an unknown tip is a 404", async () => {
    expect(await plan(dir, "nope", "user")).toEqual({ error: "unknown tip", status: 404 });
  });

  test("a scope the tip can't be written to is a 400", async () => {
    writeFileSync(join(configDir, "settings.json"), "{ nope");
    const r = await plan(dir, "deny-tool-WebFetch", "user");
    expect(r).toEqual({ error: "this tip can't be applied to that scope", status: 400 });
  });

  test("a wrong-typed permissions block is refused for that scope", async () => {
    writeFileSync(join(configDir, "settings.json"), JSON.stringify({ permissions: "x" }));
    const r = await plan(dir, "deny-tool-WebFetch", "user");
    expect(r).toEqual({ error: "this tip can't be applied to that scope", status: 400 });
  });

  test("plans a hook removal for the scope holding the command", async () => {
    const command = "echo hi";
    writeFileSync(
      join(configDir, "settings.json"),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } }),
    );
    const label = "SessionStart:startup hook 1";
    const record: HookRecord = {
      event: "SessionStart",
      hookName: "SessionStart:startup",
      command,
      content: "c",
      kind: "success",
    };
    const id = "hook-remove-sessionstart-startup-hook-1";
    const extra = { hooks: new Map([[label, record]]) };
    const pieces = [piece("Hook output", label)];
    const p = (await plan(dir, id, "user", pieces, extra)) as Plan;
    expect(p.change).toEqual({ op: "removeHook", event: "SessionStart", command });
    expect(p.target).toBe(join(configDir, "settings.json"));
    const none = await plan(dir, id, "local", pieces, extra);
    expect(none).toMatchObject({ status: 400 });
    expect(readFileSync(join(configDir, "settings.json"), "utf8")).toContain(command);
  });
});
