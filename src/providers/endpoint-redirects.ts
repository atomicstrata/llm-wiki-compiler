/**
 * Redirect policy for endpoints that are not stock OpenAI: hosted gateways,
 * Ollama, and any base URL the user configured.
 *
 * `fetch` follows redirects by default. A 307 or 308 then sends the whole
 * prompt to a host the user never chose, and a 301, 302 or 303 turns the POST
 * into an empty GET that fails for no visible reason. So a configured URL must
 * be the final one, and a redirect is refused with a message that says how to
 * correct it.
 */

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Marks a refusal. The OpenAI SDK copies it from the error body to `error.code`. */
const REDIRECT_REFUSED = "redirect_refused";

const ISSUES_URL = "https://github.com/atomicstrata/llm-wiki-compiler/issues";

/** What to do when the base URL came from the environment variable `setting`. */
export function baseURLAdvice(setting: string): string {
  return `Check that address, then set ${setting} to the final API base URL. It usually ends in /v1 and leaves out the rest of the request path.`;
}

/** What to do when the base URL is built into llmwiki, so there is no setting to correct. */
export function builtInURLAdvice(baseURL: string): string {
  return `${baseURL} is built into llmwiki, so please report this at ${ISSUES_URL}.`;
}

/** True for an error that stands for a refused redirect. Sending the request again cannot help. */
export function isRedirectRefusal(error: unknown): boolean {
  const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
  // A server may use the same code for a failure of its own, but not with a redirect status.
  return code === REDIRECT_REFUSED && typeof status === "number" && REDIRECT_STATUSES.has(status);
}

/**
 * Where a redirect points, as its origin only. The path, query and userinfo
 * come from the server and may carry a credential.
 */
function describeTarget(location: string | null, requestURL: string): string {
  if (location !== null && URL.canParse(location, requestURL)) {
    const { origin, protocol } = new URL(location, requestURL);
    const isHttp = protocol === "http:" || protocol === "https:";
    if (isHttp) return origin === new URL(requestURL).origin ? "an address on the same server" : origin;
  }
  return "an address that cannot be used";
}

/** Send one request without following a redirect; `refusal` is set when the answer was one. */
async function fetchOnce(url: string, init: RequestInit | undefined, advice: string) {
  const response = await fetch(url, { ...init, redirect: "manual" });
  if (!REDIRECT_STATUSES.has(response.status)) return { response };
  // Nobody reads the body, so one that broke off does not change the answer.
  await response.body?.cancel().catch(() => {});
  const target = describeTarget(response.headers.get("location"), url);
  const message = `The model endpoint answered with a redirect to ${target}. llmwiki does not follow redirects for model requests. ${advice}`;
  return { response, refusal: { message, code: REDIRECT_REFUSED } };
}

/**
 * A `fetch` for an OpenAI SDK client that refuses redirects. The refusal is an
 * error response, because the SDK repeats a request whose `fetch` throws. Of
 * the server's own headers only the request id is kept: another one may ask the
 * SDK to retry.
 */
export function refuseRedirects(advice: string) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { response, refusal } = await fetchOnce(input instanceof Request ? input.url : String(input), init, advice);
    if (!refusal) return response;
    const headers = new Headers({ "x-should-retry": "false" });
    const requestId = response.headers.get("x-request-id");
    if (requestId) headers.set("x-request-id", requestId);
    return Response.json({ error: refusal }, { status: response.status, headers });
  };
}

/** The same policy for a request made without the SDK: throws the error the SDK would. */
export async function fetchWithoutRedirects(url: string, init: RequestInit, advice: string): Promise<Response> {
  const { response, refusal } = await fetchOnce(url, init, advice);
  if (!refusal) return response;
  throw Object.assign(new Error(`${response.status} ${refusal.message}`), { status: response.status, code: refusal.code });
}
