import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("tap appends a statusline line and passes stdin to ccstatusline", async () => {
  const t = mkdtempSync(join(tmpdir(), "tap-"));
  const home = join(t, "home");
  const bin = join(t, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  const out = join(t, "received");
  writeFileSync(join(bin, "bunx"), `#!/usr/bin/env bash\ncat > "${out}"\n`);
  chmodSync(join(bin, "bunx"), 0o755);
  const input = JSON.stringify({
    session_id: "s1",
    model: { id: "m" },
    rate_limits: { seven_day: { used_percentage: 5, resets_at: 10 } },
  });
  const proc = Bun.spawn(["bash", join(import.meta.dir, "..", "bin", "statusline-tap.sh")], {
    stdin: new TextEncoder().encode(input),
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
  });
  await proc.exited;
  expect(readFileSync(out, "utf8")).toBe(input);
  const line = JSON.parse(
    readFileSync(join(home, ".claude/quota-ledger/statusline.jsonl"), "utf8").trim(),
  );
  expect(line).toMatchObject({ source: "statusline", session: "s1", model: "m" });
  expect(line.rate_limits.seven_day.used_percentage).toBe(5);
});
