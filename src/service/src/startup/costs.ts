import type { Ledger } from "../ledger";
import { CountFailed, type CountFn, type CountRequest } from "./count-tokens";
import { hashPiece } from "./pieces";
import type { PieceKind } from "./types";

const USER_X = { role: "user", content: "x" } as const;
const MIN_TOOL = { name: "x", description: "x", input_schema: { type: "object" } };

const withBetas = (req: CountRequest, betas: string[]): CountRequest =>
  betas.length > 0 ? { ...req, betas } : req;

/** Returns the cached token count for a block hash and model, or null when it has not been counted. Betas never key the cache. */
export function cachedCount(ledger: Ledger, model: string, hash: string): number | null {
  const row = ledger.db
    .query("SELECT tokens FROM block_counts WHERE hash = ? AND model = ?")
    .get(hash, model) as { tokens: number } | null;
  return row ? row.tokens : null;
}

function store(ledger: Ledger, model: string, hash: string, tokens: number): void {
  ledger.db
    .query(
      "INSERT OR REPLACE INTO block_counts (hash, model, tokens, counted_at) VALUES (?, ?, ?, ?)",
    )
    .run(hash, model, tokens, new Date().toISOString());
}

async function cached(
  ledger: Ledger,
  model: string,
  hash: string,
  measure: () => Promise<number>,
): Promise<number> {
  const hit = cachedCount(ledger, model, hash);
  if (hit !== null) return hit;
  const tokens = await measure();
  store(ledger, model, hash, tokens);
  return tokens;
}

const probes: Record<
  PieceKind,
  {
    baseline: (model: string) => CountRequest;
    probe: (model: string, payload: string | Record<string, unknown>) => CountRequest;
  }
> = {
  system: {
    baseline: (model) => ({ model, messages: [USER_X] }),
    probe: (model, payload) => ({
      model,
      system: [{ type: "text", text: String(payload) }],
      messages: [USER_X],
    }),
  },
  tool: {
    baseline: (model) => ({ model, tools: [MIN_TOOL], messages: [USER_X] }),
    probe: (model, payload) => ({
      model,
      tools: [MIN_TOOL, payload as Record<string, unknown>],
      messages: [USER_X],
    }),
  },
  message: {
    baseline: (model) => ({ model, messages: [USER_X] }),
    probe: (model, payload) => ({
      model,
      messages: [{ role: "user", content: `x\n${String(payload)}` }],
    }),
  },
};

/** Counts one block alone as its probe minus the kind's baseline, cached by `(hash, model)`; betas are sent but not part of the key. */
export async function pieceCost(
  ledger: Ledger,
  count: CountFn,
  model: string,
  p: { hash: string; kind: PieceKind; payload: string | Record<string, unknown> },
  betas: string[] = [],
): Promise<number> {
  return cached(ledger, model, p.hash, async () => {
    const kind = probes[p.kind];
    const base = await cached(ledger, model, `baseline:${p.kind}`, () =>
      count(withBetas(kind.baseline(model), betas)),
    );
    const tokens = (await count(withBetas(kind.probe(model, p.payload), betas))) - base;
    if (tokens < 0) throw new CountFailed("unexpected response");
    return tokens;
  });
}

/** Counts listing source text as a message block, cached under the same hash a message piece would use. */
export function textCost(
  ledger: Ledger,
  count: CountFn,
  model: string,
  text: string,
  betas: string[] = [],
): Promise<number> {
  return pieceCost(
    ledger,
    count,
    model,
    { hash: hashPiece("message", text), kind: "message", payload: text },
    betas,
  );
}

/** Counts the whole configuration (system, tools and the sent message parts) once, cached under its config hash. With no sent parts it sends the probes' placeholder `x` because the endpoint rejects empty user content; that token lands in `framing`. */
export function configCost(
  ledger: Ledger,
  count: CountFn,
  model: string,
  req: {
    system: { type: "text"; text: string }[];
    tools: Record<string, unknown>[];
    sentParts: string[];
  },
  configHash: string,
  betas: string[] = [],
): Promise<number> {
  return cached(ledger, model, configHash, () =>
    count(
      withBetas(
        {
          model,
          system: req.system,
          tools: req.tools,
          messages: [{ role: "user", content: req.sentParts.join("\n") || USER_X.content }],
        },
        betas,
      ),
    ),
  );
}
