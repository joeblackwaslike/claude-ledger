import { reattributeProjects } from "../src/ingest";
import { Ledger } from "../src/ledger";
import { defaultConfig } from "../src/main";

const config = defaultConfig();
const ledger = new Ledger(config.ledgerPath);
try {
  const changed = await reattributeProjects(ledger, config.transcriptsRoot);
  console.log(`re-filed ${changed} rows under their session's project`);
} finally {
  ledger.db.close();
}
