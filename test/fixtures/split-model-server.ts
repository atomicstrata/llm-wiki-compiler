/**
 * Loopback OpenAI-compatible servers for the dedicated-extraction routing
 * tests. Each server records the authorization header, the other request
 * headers and the decoded body of every request, so a test can prove which
 * destination received which credential and wire shape. Responses are
 * deterministic fixture data, not model-quality claims.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** The subset of a chat or embeddings request body the tests inspect. */
export interface FixtureRequestBody {
  model: string;
  input?: string | string[];
  messages?: { role: string; content: string }[];
  response_format?: { type: string; json_schema: { name: string; schema: unknown; strict?: boolean } };
  tools?: { function: { name: string } }[];
}

/** One request as the server received it. */
export interface RecordedRequest {
  path: string;
  authorization: string | undefined;
  headers: IncomingMessage["headers"];
  body: FixtureRequestBody;
}

/** Settings a test may change to make the server misbehave. */
export interface ServerBehavior {
  finishReason: string;
  extractionContent: string;
  /** Reject `strict: true` schemas outside OpenAI's strict subset, as a strict-only endpoint does. */
  enforceStrictSubset: boolean;
}

const concept = { concept: "Idempotency", summary: "Safe retries", is_new: true, confidence: 0.98, provenance_state: "extracted" };
const EXTRACTION = JSON.stringify({ concepts: [concept] });
const PAGE = "# Idempotency\n\nIdempotency prevents duplicate imports across retries. ^[alpha.md:1-3]";
const EMBEDDING_DIMENSIONS = 4;

/**
 * Why `schema` is not in the strict subset (every property required, no extra
 * properties, no array bounds), or undefined when it is. The path names the
 * first offending node, as a real endpoint's 400 does.
 */
function strictSubsetViolation(schema: unknown, at = "schema"): string | undefined {
  if (!schema || typeof schema !== "object") return undefined;
  const node = schema as Record<string, unknown>;
  return nodeViolation(node, at) ?? childViolation(node, at);
}

/** Violations of the strict subset that belong to this node alone. */
function nodeViolation(node: Record<string, unknown>, at: string): string | undefined {
  if ("maxItems" in node || "minItems" in node) return `${at}: array bounds are not supported`;
  const properties = node.properties as Record<string, unknown> | undefined;
  if (!properties) return undefined;
  if (node.additionalProperties !== false) return `${at}: additionalProperties must be false`;
  const required = new Set((node.required as string[] | undefined) ?? []);
  const missing = Object.keys(properties).find((key) => !required.has(key));
  return missing ? `${at}: '${missing}' is not in required` : undefined;
}

/** The first violation among a node's property and item schemas. */
function childViolation(node: Record<string, unknown>, at: string): string | undefined {
  const properties = (node.properties ?? {}) as Record<string, unknown>;
  const children = [...Object.entries(properties).map(([key, child]) => [`${at}.${key}`, child] as const),
    ...(node.items ? [[`${at}.items`, node.items] as const] : [])];
  for (const [path, child] of children) {
    const violation = strictSubsetViolation(child, path);
    if (violation) return violation;
  }
  return undefined;
}

/** Read one request body in full before the server answers. */
async function readBody(request: IncomingMessage): Promise<FixtureRequestBody> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString() || "{}");
}

/** A deterministic vector per input, shaped like the embeddings API. */
function embeddingsEnvelope(body: FixtureRequestBody) {
  const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ""];
  return { object: "list", model: body.model, usage: { prompt_tokens: 1, total_tokens: 1 },
    data: inputs.map((_, index) => ({ object: "embedding", index, embedding: Array(EMBEDDING_DIMENSIONS).fill(0.5) })) };
}

/** A chat completion carrying `content`. */
function chatEnvelope(body: FixtureRequestBody, content: string, finishReason: string) {
  return { id: "fixture", object: "chat.completion", model: body.model,
    choices: [{ index: 0, finish_reason: finishReason, message: { role: "assistant", content } }] };
}

/** Launch one server whose requests are inspectable and whose lifecycle the test owns. */
export async function recordingServer() {
  const requests: RecordedRequest[] = [];
  const behavior: ServerBehavior = { finishReason: "stop", extractionContent: EXTRACTION, enforceStrictSubset: false };
  const server = createServer(async (request, response: ServerResponse) => {
    const body = await readBody(request);
    const path = request.url ?? "";
    requests.push({ path, authorization: request.headers.authorization, headers: { ...request.headers }, body });
    const violation = behavior.enforceStrictSubset && body.response_format?.json_schema.strict === true
      ? strictSubsetViolation(body.response_format.json_schema.schema) : undefined;
    if (violation) {
      response.writeHead(400, { "Content-Type": "application/json" });
      return void response.end(JSON.stringify({ error: { message: `Invalid schema for response_format: ${violation}`, type: "invalid_request_error" } }));
    }
    const payload = path.endsWith("/embeddings") ? embeddingsEnvelope(body)
      : body.response_format ? chatEnvelope(body, behavior.extractionContent, behavior.finishReason)
        : chatEnvelope(body, PAGE, "stop");
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(payload));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const close = () => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    // Bun may already have stopped the listener once its connections closed.
    server.close((error) => (error && !error.message.includes("not running") ? reject(error) : resolve()));
  });
  return { requests, behavior, baseURL, close };
}

/** The running fixture server type. */
export type RecordingServer = Awaited<ReturnType<typeof recordingServer>>;
