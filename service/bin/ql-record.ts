import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

try {
  const i = process.argv.indexOf("--source");
  const source = i >= 0 ? process.argv[i + 1] : undefined;
  const { result: _result, ...envelope } = JSON.parse(await Bun.stdin.text());
  if (source && typeof envelope === "object" && envelope !== null) {
    const inbox = process.env.QL_INBOX || join(homedir(), ".claude", "quota-ledger", "inbox.jsonl");
    mkdirSync(dirname(inbox), { recursive: true });
    appendFileSync(inbox, `${JSON.stringify({ ts: new Date().toISOString(), source, envelope })}\n`);
  }
} catch {}
process.exit(0);
