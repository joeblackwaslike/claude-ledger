import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const KEEP = [
  "usage",
  "modelUsage",
  "total_cost_usd",
  "uuid",
  "session_id",
  "is_error",
  "subtype",
  "duration_ms",
  "num_turns",
];

try {
  const i = process.argv.indexOf("--source");
  const source = i >= 0 ? process.argv[i + 1] : undefined;
  const raw = JSON.parse(await Bun.stdin.text());
  if (source && typeof raw === "object" && raw !== null) {
    const envelope = Object.fromEntries(KEEP.filter((k) => k in raw).map((k) => [k, raw[k]]));
    const inbox = process.env.QL_INBOX || join(homedir(), ".claude", "quota-ledger", "inbox.jsonl");
    mkdirSync(dirname(inbox), { recursive: true, mode: 0o700 });
    appendFileSync(inbox, `${JSON.stringify({ ts: new Date().toISOString(), source, envelope })}\n`, {
      mode: 0o600,
    });
  }
} catch {}
process.exit(0);
