/**
 * Verify Kunavo's opt-in chat path with synthetic inputs and in-memory HTTP
 * responses. Conflicting OpenAI settings must stay out of gateway requests.
 * Exercise the provider through the same factory the compiler uses.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { getActiveProviderName, getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { restoreEnv, restoreGlobals, stubEnv, stubGlobal } from "./stubs.js";

/** Use a disposable gateway key and competing OpenAI defaults. */
function selectKunavo(key: string | undefined): void {
  stubEnv("LLMWIKI_PROVIDER", "kunavo");
  stubEnv("LLMWIKI_MODEL", undefined);
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", undefined);
  stubEnv("KUNAVO_API_KEY", key);
  stubEnv("OPENAI_API_KEY", "other-key");
  stubEnv("OPENAI_BASE_URL", "https://other.invalid/v1");
}

/** Record only the fields asserted by the synthetic request checks. */
function captureRequest(response: Response) {
  const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
  stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return response;
  });
  return calls;
}

describe("Kunavo chat", () => {
  afterEach(() => { restoreGlobals(); restoreEnv(); });

  it("does not select the gateway just because a key is set", () => {
    stubEnv("KUNAVO_API_KEY", "gateway-only");
    stubEnv("LLMWIKI_PROVIDER", undefined);
    stubEnv("LLMWIKI_MODEL", undefined);
    expect(getActiveProviderName()).toBe("anthropic");
  });

  it.each([undefined, "", "  "])("requires its own nonblank credential: %j", (key) => {
    selectKunavo(key);
    expect(() => getProvider()).toThrow("KUNAVO_API_KEY");
  });

  it("keeps other endpoint credentials out of the default model's tool request", async () => {
    selectKunavo("  gateway-only  ");
    stubEnv("OPENAI_ORG_ID", "unrelated-organization");
    stubEnv("OPENAI_PROJECT_ID", "unrelated-project");
    stubEnv("OPENAI_CUSTOM_HEADERS", "X-Proxy-Token: private\nAuthorization: Bearer other\nContent-Type: text/plain");
    const tool = { name: "extract", description: "Extract titles", input_schema: { type: "object" } };
    const toolCall = { type: "function", function: { name: "extract", arguments: '{"pages":[]}' } };
    const calls = captureRequest(Response.json({ choices: [{ message: { tool_calls: [toolCall] } }] }));
    expect(resolveActiveModelId()).toBe("claude-haiku-4-5");
    const result = await getProvider().toolCall("Extract", [{ role: "user", content: "Example" }], [tool], 64);
    expect(result).toBe('{"pages":[]}');
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe("https://api.kunavo.com/v1/chat/completions");
    expect(call.body.model).toBe("claude-haiku-4-5");
    expect(call.body.tool_choice).toBe("required");
    expect(call.headers.get("authorization")).toBe("Bearer gateway-only");
    expect(call.headers.get("content-type")).toBe("application/json");
    for (const header of ["openai-organization", "openai-project", "x-proxy-token"]) {
      expect(call.headers.has(header)).toBe(false);
    }
  });

  it("honors an explicit bare model ID for streamed output", async () => {
    selectKunavo("gateway-only");
    stubEnv("LLMWIKI_MODEL", "claude-sonnet-4-6");
    const calls = captureRequest(new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n', {
      headers: { "Content-Type": "text/event-stream" },
    }));
    expect(resolveActiveModelId()).toBe("claude-sonnet-4-6");
    const result = await getProvider().stream("Reply", [{ role: "user", content: "Example" }], 16);
    expect(result).toBe("hello");
    expect(calls[0]!.body.model).toBe("claude-sonnet-4-6");
    expect(calls[0]!.body.stream).toBe(true);
  });

  it("refuses single and batch embeddings before any network request", async () => {
    selectKunavo("gateway-only");
    const calls = captureRequest(Response.json({}));
    const provider = getProvider();
    await expect(provider.embed("example")).rejects.toThrow("LLMWIKI_EMBEDDING_PROVIDER");
    await expect(provider.embedBatch!(["example"])).rejects.toThrow("LLMWIKI_EMBEDDING_PROVIDER");
    expect(calls).toHaveLength(0);
  });
});
