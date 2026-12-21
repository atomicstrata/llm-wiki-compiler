/**
 * Answer-model client for the live held-out run.
 *
 * One OpenAI-compatible chat call per case and arm with the frozen parameters.
 * The credential comes from the environment and is never written anywhere.
 * Every call has a finite timeout. Transient failures (HTTP 429/5xx, network
 * errors, timeouts) are retried a bounded number of times; a content failure
 * (HTTP 4xx, a reply that is not the expected JSON shape, an empty answer, or one cut
 * off at the completion limit, finish_reason "length") is
 * never retried. A call that fails is returned as an error record with a null
 * answer so the caller records the answer as unknown instead of scoring it zero.
 * Token usage the server did not report stays null, never zero.
 */

/** Frozen call parameters from the run manifest plus the operator's per-call deadline. */
export interface ModelSettings {
  model: string;
  temperature: number;
  /** Empty means the model takes no such field and it is omitted from the request. */
  reasoning_effort: string;
  max_completion_tokens: number;
  timeoutMs: number;
}

export interface ModelCall {
  answer: string | null;
  error: string | null;
  attempts: number;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 2000;
const TRANSIENT_STATUS = (status: number): boolean => status === 429 || status >= 500;

interface Attempt { reply?: Record<string, unknown>; error?: string; transient: boolean }

async function postChat(system: string, user: string, settings: ModelSettings): Promise<Response> {
  const { OPENAI_BASE_URL: base, OPENAI_API_KEY: key } = process.env;
  if (!base || !key) throw new Error("OPENAI_BASE_URL and OPENAI_API_KEY must be set for the live run");
  return fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(settings.timeoutMs),
    body: JSON.stringify({
      model: settings.model, temperature: settings.temperature,
      ...(settings.reasoning_effort ? { reasoning_effort: settings.reasoning_effort } : {}),
      max_completion_tokens: settings.max_completion_tokens, stream: false,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
  });
}

/** A body that is not a JSON object is a content failure, not a transient one. */
async function readReply(response: Response): Promise<Attempt> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && !Array.isArray(body)) return { reply: body as Record<string, unknown>, transient: false };
  } catch { /* falls through to the malformed-reply error below */ }
  return { error: "malformed reply", transient: false };
}

async function attempt(system: string, user: string, settings: ModelSettings): Promise<Attempt> {
  try {
    const response = await postChat(system, user, settings);
    if (!response.ok) return { error: `HTTP ${response.status}`, transient: TRANSIENT_STATUS(response.status) };
    return await readReply(response);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), transient: true };
  }
}

/** The server stopped at the completion limit: the text is cut off and must not be graded as a complete answer. */
function wasCutOff(reply: Record<string, unknown> | undefined): boolean {
  const choices = reply?.choices;
  return Array.isArray(choices) && (choices[0] as { finish_reason?: unknown } | undefined)?.finish_reason === "length";
}

/** The first choice's text, or null when the reply does not carry a non-empty string answer. */
function answerText(reply: Record<string, unknown> | undefined): string | null {
  const choices = reply?.choices;
  const content = Array.isArray(choices) ? (choices[0] as { message?: { content?: unknown } } | undefined)?.message?.content : undefined;
  return typeof content === "string" && content.trim() !== "" ? content.trim() : null;
}

/** A token count the server reported as a non-negative integer; anything else is unknown. */
function reportedCount(reply: Record<string, unknown> | undefined, key: "prompt_tokens" | "completion_tokens"): number | null {
  const value = (reply?.usage as Record<string, unknown> | undefined)?.[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** Ask the answer model once (plus bounded transient retries) and report usage and latency. */
export async function askModel(system: string, user: string, settings: ModelSettings): Promise<ModelCall> {
  const started = Date.now();
  let outcome = await attempt(system, user, settings);
  let attempts = 1;
  while (outcome.error && outcome.transient && attempts <= MAX_RETRIES) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * attempts));
    outcome = await attempt(system, user, settings);
    attempts += 1;
  }
  const cutOff = !outcome.error && wasCutOff(outcome.reply);
  const answer = outcome.error || cutOff ? null : answerText(outcome.reply);
  const error = outcome.error ?? (cutOff ? "truncated (finish_reason=length)" : answer ? null : outcome.reply && !Array.isArray(outcome.reply.choices) ? "malformed reply" : "empty answer");
  return {
    answer, error, attempts, latencyMs: Date.now() - started,
    inputTokens: reportedCount(outcome.reply, "prompt_tokens"), outputTokens: reportedCount(outcome.reply, "completion_tokens"),
  };
}
