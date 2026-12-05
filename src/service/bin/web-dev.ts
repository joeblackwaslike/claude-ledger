import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiHandler } from "../src/api";
import { ingestFile } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { QuotaPoller } from "../src/poller";
import { BreakdownJobs } from "../src/startup/breakdown";
import type { CountFn } from "../src/startup/count-tokens";
import { profilePass } from "../src/startup/profile";

const root = join(import.meta.dir, "..");
const fixtures = join(root, "test/fixtures/startup");
const work = mkdtempSync(join(tmpdir(), "ql-web-dev-"));
const home = join(work, "home");
const webOut = join(work, "web");
mkdirSync(home, { recursive: true });
cpSync(join(fixtures, "home"), home, { recursive: true });

const log = (m: string) => console.log(m);
const ledger = new Ledger(join(work, "ledger.db"));
const HOUR = 3600e3;
const now = Date.now();

const PROJECTS = ["/work/alpha", "/work/beta", null] as const;

function retime(text: string, salt: string, ageMs: number, cwd: string | null, grow: number) {
  return text
    .split("\n")
    .filter(Boolean)
    .map((l, i) => {
      const rec = JSON.parse(l);
      if (rec.type !== "assistant") return l;
      rec.timestamp = new Date(now - ageMs + i * 1000).toISOString();
      rec.requestId = `req_${salt}_${i}`;
      rec.message.id = `msg_${salt}_${i}`;
      rec.message.model = "claude-sonnet-5-5";
      if (cwd) rec.cwd = cwd;
      rec.message.usage.cache_creation_input_tokens = Math.round(
        rec.message.usage.cache_creation_input_tokens * grow,
      );
      return JSON.stringify(rec);
    })
    .join("\n");
}

async function seed() {
  const main = await Bun.file(join(fixtures, "session.jsonl")).text();
  const sub = await Bun.file(join(fixtures, "subagent.jsonl")).text();
  for (let i = 0; i < 9; i++) {
    const sid = `0000000${i}-aaaa-bbbb-cccc-00000000000${i}`;
    const dir = join(work, "projects", `p${i % 3}`);
    mkdirSync(join(dir, sid, "subagents"), { recursive: true });
    const age = (i + 1) * 1.5 * HOUR;
    const grow = i === 0 ? 3 : 1;
    const cwd = PROJECTS[i % 3] ?? null;
    const file = join(dir, `${sid}.jsonl`);
    writeFileSync(file, `${retime(main, `m${i}`, age, cwd, grow)}\n`);
    await ingestFile(ledger, file, {});
    const agent = join(dir, sid, "subagents", `agent-a${i}bcdef0.jsonl`);
    writeFileSync(agent, `${retime(sub, `s${i}`, age - 60e3, cwd, 1)}\n`);
    writeFileSync(
      join(dir, sid, "subagents", `agent-a${i}bcdef0.meta.json`),
      JSON.stringify({ agentType: i % 2 ? "general-purpose" : "Explore" }),
    );
    await ingestFile(ledger, agent, {});
  }
  const bare = await Bun.file(join(fixtures, "no-request.jsonl")).text();
  const bareDir = join(work, "projects", "p-bare");
  mkdirSync(bareDir, { recursive: true });
  const bareFile = join(bareDir, "00000099-aaaa-bbbb-cccc-000000000099.jsonl");
  writeFileSync(bareFile, `${retime(bare, "bare", 30 * 60e3, "/work/alpha", 1)}\n`);
  await ingestFile(ledger, bareFile, {});
  await profilePass(ledger, { home, log });
}

const counted: CountFn = async (req) => {
  await Bun.sleep(50);
  return Math.ceil(JSON.stringify(req).length / 4);
};

await seed();
const built = Bun.spawnSync(["bash", join(root, "scripts/build-web.sh"), webOut], {
  stdout: "inherit",
  stderr: "inherit",
});
if (built.exitCode !== 0) throw new Error("web build failed");

const api = apiHandler({
  ledger,
  poller: new QuotaPoller({ ledger, readToken: () => ({ ok: false, state: "no-credentials" }) }),
  breakdowns: new BreakdownJobs({ ledger, count: () => counted, home, log }),
  version: "dev",
});

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/"))
      return api(new Request(`${url.origin}${url.pathname.slice(4)}${url.search}`, req));
    const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if (!["index.html", "app.js", "app.css"].includes(name))
      return new Response("not found", { status: 404 });
    return new Response(Bun.file(join(webOut, name)));
  },
});

console.log(`web-dev: http://127.0.0.1:${server.port}/`);
