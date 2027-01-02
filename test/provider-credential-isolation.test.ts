/**
 * @file Verify the credential and destination together at the HTTP boundary.
 * OpenAI-compatible clients can inherit the OpenAI key, URL, account ids and
 * custom headers. Supply all of them as competing defaults and intercept every
 * request. Only the `openai` provider may send them. The same requests show
 * which endpoints refuse a redirect: all but stock OpenAI.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { OpenAICompatibleGateway } from "../src/providers/openai-compatible-gateway.js";
import { SUPPORTED_PROVIDER_INPUTS, normalizeProviderName } from "../src/utils/constants.js";
import { buildProvider, getProvider } from "../src/utils/provider.js";
import { restoreEnv, restoreGlobals, stubEnv, stubGlobal } from "./stubs.js";

/** Independent expectations: changing a production endpoint must not update the test. */
const gateways = [
  ["minimax", "MINIMAX_API_KEY", "https://api.minimax.io/v1"],
  ["copilot", "GITHUB_TOKEN", "https://api.githubcopilot.com"],
  ["orcarouter", "ORCAROUTER_API_KEY", "https://api.orcarouter.ai/v1"],
  ["atlascloud", "ATLASCLOUD_API_KEY", "https://api.atlascloud.ai/v1"],
  ["runcrate", "RUNCRATE_API_KEY", "https://api.runcrate.ai/v1"],
  ["morse", "MORSE_API_KEY", "https://inference.trymorse.ai/v1"],
  ["nodecode", "NODECODE_API_KEY", "https://api.nodecode.ai/v1"],
  ["atlara", "ATLARA_API_KEY", "https://api.atlara.ai/v1"],
  ["hopscotch", "HOPSCOTCH_API_KEY", "https://api.hopscotchlabs.ai/v1"],
  ["straitly", "STRAITLY_API_KEY", "https://api.straitly.ai/v1"],
  ["trustedrouter", "TRUSTEDROUTER_API_KEY", "https://api.trustedrouter.com/v1"],
  ["kunavo", "KUNAVO_API_KEY", "https://api.kunavo.com/v1"],
  ["sidehop", "SIDEHOP_API_KEY", "https://api.sidehop.com/v1"],
  // Ollama takes no key variable; its client always sends the placeholder "ollama".
  ["ollama", null, "http://ollama.invalid:11434/v1"],
] as const;

/**
 * Providers that are not OpenAI-compatible endpoints of their own. Every other
 * accepted provider name must have a row above, so add a name here only when it
 * is the user's own OpenAI setup or does not use the OpenAI client at all.
 */
const NON_GATEWAYS = new Set([
  "offline", // no network
  "anthropic", // Anthropic client
  "claude-agent", // local Claude Code login
  "codex-agent", // local CLI
  "converse", // own HTTP client
  "openai", // the provider these OpenAI settings belong to
]);

/** Competing OpenAI settings that no other endpoint may receive. */
function stubHostileOpenAIEnv(): void {
  stubEnv("OPENAI_API_KEY", "leaked-key");
  stubEnv("OPENAI_BASE_URL", "https://openai.invalid/v1");
  stubEnv("OPENAI_ORG_ID", "leaked-organization");
  stubEnv("OPENAI_PROJECT_ID", "leaked-project");
  stubEnv("OPENAI_ADMIN_KEY", "leaked-admin");
  stubEnv("OPENAI_CUSTOM_HEADERS", "AuThOrIzAtIoN: Bearer leaked\nX-Proxy-Token: leaked");
}

/** Select `provider` with a disposable key for every gateway and no other overrides. */
function selectProvider(provider: string): void {
  stubHostileOpenAIEnv();
  stubEnv("LLMWIKI_PROVIDER", provider);
  for (const name of ["LLMWIKI_MODEL", "LLMWIKI_EMBEDDING_MODEL", "LLMWIKI_OPENAI_EXTRA_BODY"]) stubEnv(name, undefined);
  for (const name of ["ATLASCLOUD_BASE_URL", "ATLAS_CLOUD_BASE_URL", "OLLAMA_EMBEDDINGS_HOST"]) stubEnv(name, undefined);
  stubEnv("OLLAMA_HOST", "http://ollama.invalid:11434/v1");
  for (const [, variable] of gateways) if (variable) stubEnv(variable, `test-${variable}`);
}

/** Intercept every request and answer it with `body`. */
function captureRequests(body: unknown) {
  const requests: Array<{ url: string; headers: Headers; redirect: RequestRedirect | undefined }> = [];
  stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url: String(url), headers: new Headers(init.headers), redirect: init.redirect });
    return Response.json(body);
  });
  return requests;
}

/** Assert one request went to `url`, not to be redirected, with only `key` and nothing from the OpenAI settings. */
function expectIsolated(requests: ReturnType<typeof captureRequests>, url: string, key: string): void {
  expect(requests.map((request) => request.url)).toEqual([url]);
  const { headers, redirect } = requests[0]!;
  expect(redirect).toBe("manual");
  expect(headers.get("authorization")).toBe(`Bearer ${key}`);
  for (const name of ["openai-organization", "openai-project", "x-proxy-token"]) {
    expect(headers.has(name)).toBe(false);
  }
  expect(JSON.stringify([...headers])).not.toContain("leaked");
}

/** The key a row's provider must send. */
function expectedKey(variable: string | null): string {
  return variable ? `test-${variable}` : "ollama";
}

const CHAT_REPLY = { choices: [{ message: { role: "assistant", content: "ok" } }] };
const EMBEDDING_REPLY = { data: [{ index: 0, embedding: [0.1, 0.2] }] };

describe("OpenAI-compatible credential isolation", () => {
  afterEach(() => { restoreGlobals(); restoreEnv(); });

  it.each(gateways)("%s sends only its own key to its own endpoint", async (provider, variable, endpoint) => {
    selectProvider(provider);
    const requests = captureRequests(CHAT_REPLY);
    await getProvider().complete("Reply briefly", [{ role: "user", content: "Hello" }], 16);
    expectIsolated(requests, `${endpoint}/chat/completions`, expectedKey(variable));
  });

  it("isolates OrcaRouter embeddings", async () => {
    selectProvider("orcarouter");
    const requests = captureRequests(EMBEDDING_REPLY);
    await getProvider().embed("example");
    expectIsolated(requests, "https://api.orcarouter.ai/v1/embeddings", "test-ORCAROUTER_API_KEY");
  });

  it("isolates a separate Ollama embeddings host", async () => {
    selectProvider("ollama");
    stubEnv("OLLAMA_EMBEDDINGS_HOST", "http://127.0.0.1:11500/v1");
    const requests = captureRequests(EMBEDDING_REPLY);
    await getProvider().embed("example");
    expectIsolated(requests, "http://127.0.0.1:11500/v1/embeddings", "ollama");
  });

  it("leaves the openai provider's own settings in place", async () => {
    selectProvider("openai");
    stubEnv("OPENAI_CUSTOM_HEADERS", "X-Proxy-Token: mine");
    const requests = captureRequests(CHAT_REPLY);
    await getProvider().complete("Reply briefly", [{ role: "user", content: "Hello" }], 16);
    const { headers } = requests[0]!;
    expect(headers.get("openai-organization")).toBe("leaked-organization");
    expect(headers.get("openai-project")).toBe("leaked-project");
    expect(headers.get("x-proxy-token")).toBe("mine");
  });

  it("leaves stock OpenAI's redirect handling to the SDK", async () => {
    selectProvider("openai");
    stubEnv("OPENAI_BASE_URL", undefined);
    const requests = captureRequests(CHAT_REPLY);
    await getProvider().complete("Reply briefly", [{ role: "user", content: "Hello" }], 16);
    expect(requests.map(({ url, redirect }) => ({ url, redirect })))
      .toEqual([{ url: "https://api.openai.com/v1/chat/completions", redirect: undefined }]);
  });
});

describe("a redirect from a built-in gateway URL", () => {
  afterEach(() => { restoreGlobals(); restoreEnv(); });

  it.each(gateways.filter(([name]) => name !== "ollama"))("%s asks the user to report it", async (provider, _variable, endpoint) => {
    selectProvider(provider);
    stubGlobal("fetch", async () => new Response(null, { status: 308, headers: { location: "https://moved.example/v1" } }));
    const failure = getProvider().complete("Reply briefly", [{ role: "user", content: "Hello" }], 16);
    await expect(failure).rejects.toThrow("308 The model endpoint answered with a redirect to https://moved.example.");
    await expect(failure).rejects.toThrow(`${endpoint} is built into llmwiki, so please report this at https://github.com/`);
  });
});

describe("every gateway is isolated by construction", () => {
  afterEach(() => { restoreGlobals(); restoreEnv(); });

  const accepted = [...new Set(SUPPORTED_PROVIDER_INPUTS.map(normalizeProviderName))]
    .filter((name) => !NON_GATEWAYS.has(name));

  it("has an HTTP-boundary row for every accepted gateway", () => {
    expect<string[]>(gateways.map(([name]) => name).sort()).toEqual([...accepted].sort());
  });

  it.each(accepted)("%s extends the isolating base class", (name) => {
    selectProvider(name);
    expect(buildProvider(name)).toBeInstanceOf(OpenAICompatibleGateway);
  });

  it.each([
    { baseURL: "https://gateway.invalid/v1", apiKey: "  " },
    { baseURL: " ", apiKey: "gateway-key" },
  ])("refuses a blank key or endpoint: %j", (options) => {
    expect(() => new OpenAICompatibleGateway("model", options)).toThrow("non-blank");
  });
});
