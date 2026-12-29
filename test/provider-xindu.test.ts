/**
 * Exercise Xindu through the compiler's factory and the real SDK serializer.
 * Stub fetch before constructing either client so no credentials leave the test.
 */
import { afterEach, beforeEach, expect, it, mock } from "bun:test";
import { getEmbeddingProvider } from "../src/utils/embedding-provider.js";
import { getActiveProviderName, getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { ensureCompileProviderAvailable } from "../src/utils/provider-guard.js";
import { restoreEnv, restoreGlobals, stubEnv, stubGlobal } from "./stubs.js";

beforeEach(() => {
  stubEnv("LLMWIKI_PROVIDER", "xindu");
  stubEnv("XINDU_API_KEY", "  chat-only  ");
  stubEnv("OPENAI_API_KEY", "other-key");
  stubEnv("LLMWIKI_MODEL", undefined);
  stubEnv("LLMWIKI_USAGE_DIRECTORY", undefined);
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", undefined);
});
afterEach(() => { restoreEnv(); restoreGlobals(); });

/** Capture the outgoing request for each synthetic response in order. */
function intercept(...responses: Response[]): Request[] {
  const requests: Request[] = [];
  stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    return responses.shift()!;
  });
  return requests;
}

it("leaves the default provider alone when only a Xindu key is present", () => {
  stubEnv("LLMWIKI_PROVIDER", undefined);
  expect(getActiveProviderName()).toBe("anthropic");
});

it.each([undefined, "", "  "])("rejects a missing or blank Xindu key before any request: %j", (key) => {
  stubEnv("XINDU_API_KEY", key);
  const fetch = mock();
  stubGlobal("fetch", fetch);
  expect(() => ensureCompileProviderAvailable(false)).toThrow("XINDU_API_KEY");
  expect(() => getProvider()).toThrow("XINDU_API_KEY");
  expect(fetch).not.toHaveBeenCalled();
});

it("requests a required extraction tool with the default model and returns its arguments", async () => {
  const tool = { name: "extract", description: "Find concepts", input_schema: { type: "object" } };
  const call = { type: "function", function: { name: tool.name, arguments: '{"concepts":[]}' } };
  const requests = intercept(Response.json({ choices: [{ message: { tool_calls: [call] } }] }));
  expect(resolveActiveModelId()).toBe("gpt-6.3-astra");
  expect(await getProvider().toolCall("Extract", [], [tool], 256)).toBe(call.function.arguments);
  expect(requests).toHaveLength(1);
  const request = requests[0]!;
  expect(request.url).toBe("https://xindu.xyz/v1/chat/completions");
  expect(request.headers.get("authorization")).toBe("Bearer chat-only");
  const body = await request.json();
  expect(body).toMatchObject({ model: "gpt-6.3-astra", tool_choice: "required",
    tools: [{ type: "function", function: { name: tool.name, parameters: tool.input_schema } }] });
  expect(body).not.toHaveProperty("stream_options");
});

it.each(["claude-opus-5-6", "gemini-4-argon"])("streams the selected model %s with its stream options", async (model) => {
  stubEnv("LLMWIKI_MODEL", model);
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", '{"stream_options":{"include_obfuscation":false}}');
  const requests = intercept(new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
    { headers: { "content-type": "text/event-stream" } }));
  const chunks: string[] = [];
  expect(await getProvider().stream("Reply", [], 16, text => chunks.push(text))).toBe("ok");
  expect(chunks).toEqual(["ok"]);
  expect(resolveActiveModelId()).toBe(model);
  expect(await requests[0]!.json()).toMatchObject({ model, stream: true, stream_options: { include_obfuscation: false } });
});

it("rejects direct embeddings and sends only the embedding key to the configured backend", async () => {
  stubEnv("LLMWIKI_EMBEDDING_PROVIDER", "openai");
  stubEnv("OPENAI_EMBEDDINGS_BASE_URL", "https://vectors.invalid/v1");
  stubEnv("OPENAI_EMBEDDINGS_API_KEY", "vectors-only");
  stubEnv("OPENAI_CUSTOM_HEADERS", undefined);
  const requests = intercept(Response.json({ data: [{ index: 0, embedding: [0.25, 0.75] }] }));
  const chat = getProvider();
  await expect(chat.embed("query")).rejects.toThrow("LLMWIKI_EMBEDDING_PROVIDER");
  await expect(chat.embedBatch!(["page"])).rejects.toThrow("LLMWIKI_EMBEDDING_PROVIDER");
  expect(requests).toHaveLength(0);
  expect(await getEmbeddingProvider().embed("query")).toEqual([0.25, 0.75]);
  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe("https://vectors.invalid/v1/embeddings");
  expect(requests[0]!.headers.get("authorization")).toBe("Bearer vectors-only");
});
