export type FirstRequest = {
  model: string;
  betas: string[];
  system: { type: "text"; text: string }[];
  tools: Record<string, unknown>[];
  messages: { role: "user" | "assistant" | "system"; content: { type: string; text?: string }[] }[];
  prompts?: string[];
};

const BETA_NAME = /^[\w.-]+$/;
export const HEAD_MAX_BYTES = 4 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const ASSISTANT_MARK = '"type":"assistant"';

function decode(v: unknown): unknown {
  return typeof v === "string" ? JSON.parse(v) : v;
}

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function normalizeMessage(raw: unknown): FirstRequest["messages"][number] | null {
  const m = asObject(raw);
  if (!m || (m.role !== "user" && m.role !== "assistant" && m.role !== "system")) return null;
  if (typeof m.content === "string")
    return { role: m.role, content: [{ type: "text", text: m.content }] };
  if (!Array.isArray(m.content)) return null;
  return { role: m.role, content: m.content as { type: string; text?: string }[] };
}

function recordedTexts(rec: Record<string, unknown>): string[] {
  const content = asObject(rec.message)?.content;
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((b) => {
    const block = asObject(b);
    return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
  });
}

function parseRecords(lines: string[]) {
  const shapes = new Map<string, unknown>();
  const blobs = new Map<string, unknown>();
  const prompts: string[] = [];
  let request: Record<string, unknown> | null = null;
  for (const line of lines) {
    if (!line.includes('"type":"api-request') && !line.includes('"type":"user"')) continue;
    const rec = asObject(JSON.parse(line));
    if (!rec) continue;
    if (rec.type === "user") prompts.push(...recordedTexts(rec).filter((t) => t.trim() !== ""));
    else if (rec.type === "api-request" && !request) request = rec;
    else if (rec.type === "api-request-shape" && typeof rec.shapeHash === "string")
      shapes.set(rec.shapeHash, rec.shape);
    else if (rec.type === "api-request-blob" && typeof rec.hash === "string")
      blobs.set(rec.hash, rec.message);
  }
  return { request, shapes, blobs, prompts };
}

function malformed(): never {
  throw new TypeError("malformed request record");
}

/** Rebuilds the first API request of a session from its transcript's `api-request*` lines, and records the user's own prompt (a subagent's task) from the transcript's `user` records as `prompts`. Returns null when the request, its shape or one of its message blobs is absent, and throws when a record that is present cannot be parsed or has the wrong shape. */
export function rebuildFirstRequest(lines: string[]): FirstRequest | null {
  const { request, shapes, blobs, prompts } = parseRecords(lines);
  if (!request || typeof request.shapeHash !== "string" || !shapes.has(request.shapeHash))
    return null;
  const params = asObject(decode(request.params));
  const shape = asObject(decode(shapes.get(request.shapeHash)));
  const tail = decode(request.tail);
  if (!params || !shape || typeof params.model !== "string" || !Array.isArray(tail))
    return malformed();
  const system = shape.system ?? [];
  const tools = shape.tools ?? [];
  const head = shape.messages ?? [];
  if (!Array.isArray(system) || !Array.isArray(tools) || !Array.isArray(head)) return malformed();
  const messages: FirstRequest["messages"] = [];
  const blobIds = tail.filter((h) => typeof h === "string");
  if (blobIds.length !== tail.length) return malformed();
  if (blobIds.some((h) => !blobs.has(h))) return null;
  for (const raw of [...head, ...blobIds.map((h) => decode(blobs.get(h)))]) {
    const m = normalizeMessage(raw);
    if (!m) return malformed();
    messages.push(m);
  }
  const betas = Array.isArray(params.betas)
    ? params.betas.filter((b): b is string => typeof b === "string" && BETA_NAME.test(b))
    : [];
  return { model: params.model, betas, system, tools, messages, prompts };
}

/** Reads a transcript's lines up to (not including) the first assistant line, in 1 MB chunks, stopping at `maxBytes`. `truncated` is true when it stopped at the limit before reaching that line. */
export async function scanHead(
  file: string,
  maxBytes = HEAD_MAX_BYTES,
): Promise<{ lines: string[]; truncated: boolean }> {
  const handle = Bun.file(file);
  const size = Math.min(handle.size, maxBytes);
  const lines: string[] = [];
  let rest = Buffer.alloc(0);
  for (let from = 0; from < size; from += CHUNK_BYTES) {
    const chunk = Buffer.from(
      await handle.slice(from, Math.min(from + CHUNK_BYTES, size)).arrayBuffer(),
    );
    rest = Buffer.concat([rest, chunk]);
    let nl = rest.indexOf(10);
    while (nl !== -1) {
      const line = rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
      if (line.includes(ASSISTANT_MARK)) return { lines, truncated: false };
      if (line) lines.push(line);
      nl = rest.indexOf(10);
    }
  }
  if (handle.size <= maxBytes && rest.length > 0) {
    const line = rest.toString("utf8");
    if (!line.includes(ASSISTANT_MARK)) lines.push(line);
  }
  return { lines, truncated: handle.size > maxBytes };
}

/** Like `scanHead`, returning only the lines. */
export async function readHead(file: string, maxBytes = HEAD_MAX_BYTES): Promise<string[]> {
  return (await scanHead(file, maxBytes)).lines;
}
