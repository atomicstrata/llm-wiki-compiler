/** Gateway body extensions must reach chat requests without replacing compile's contract. */
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { restoreEnv, restoreGlobals, stubEnv, stubGlobal } from "./stubs.js";
import { OpenAIProvider } from "../src/providers/openai.js";
import { OpenAIRequestConfigError } from "../src/providers/openai-request.js";

beforeEach(() => {
  stubEnv("LLMWIKI_OPENAI_TOKEN_PARAM", undefined);
  stubEnv("LLMWIKI_OPENAI_REASONING_EFFORT", undefined);
  stubEnv("LLMWIKI_USAGE_DIRECTORY", undefined);
  stubEnv("LLMWIKI_USAGE_EXECUTION_ID", undefined);
});
afterEach(() => { restoreEnv(); restoreGlobals(); });

/** Capture the real SDK body at transport, installing the stub before SDK construction. */
function captureRequests(response: () => Response): Record<string, unknown>[] {
  const bodies: Record<string, unknown>[] = [];
  stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return response();
  });
  return bodies;
}

it.each(["complete", "stream"] as const)("forwards extensions through %s and preserves an unset default", async (mode) => {
  for (const setting of [undefined, "  ", '{"thinking":{"type":"disabled"}}']) {
    stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", setting);
    const bodies = captureRequests(() => mode === "stream"
        ? new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n', {
          headers: { "content-type": "text/event-stream" },
        })
        : Response.json({ choices: [{ message: { content: "hello" } }] }));
    const provider = new OpenAIProvider("vendor/model", { apiKey: "test", baseURL: "http://127.0.0.1:9/v1" });
    expect(await provider[mode]("s", [], 128)).toBe("hello");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.thinking).toEqual(setting?.trim() ? { type: "disabled" } : undefined);
    expect(bodies[0]!.stream).toBe(mode === "stream" ? true : undefined);
  }
});

it("does not apply or validate chat extensions on the embedding path", async () => {
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", "not-chat-json");
  const bodies = captureRequests(() => Response.json({ data: [{ index: 0, embedding: [1, 2] }] }));
  const provider = new OpenAIProvider("vendor/model", { apiKey: "test", embeddingModel: "embed-model" });
  expect(await provider.embed("source")).toEqual([1, 2]);
  expect(bodies).toEqual([{ model: "embed-model", input: "source", encoding_format: "float" }]);
});

it("adds vendor fields while preserving required structured extraction", async () => {
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", '{"thinking":{"type":"disabled"},"temperature":0.2}');
  const bodies = captureRequests(() => Response.json({ choices: [{ message: { tool_calls: [{
      type: "function", function: { name: "extract", arguments: '{"concepts":[]}' },
    }] } }] }));
  const provider = new OpenAIProvider("vendor/model", { apiKey: "test" });
  const result = await provider.toolCall("Extract", [], [{ name: "extract", description: "Extract", input_schema: {} }], 128);
  expect(result).toBe('{"concepts":[]}');
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ thinking: { type: "disabled" }, temperature: 0.2,
    model: "vendor/model", max_tokens: 128, tool_choice: "required",
    messages: [{ role: "system", content: "Extract" }] });
});

it.each(["broken", "null", "[]", "true", "1", '"text"',
  ...["model", "messages", "tools", "tool_choice", "stream", "max_tokens", "max_completion_tokens", "reasoning_effort"]
    .map((field) => JSON.stringify({ [field]: null })),
  ...['"text"', "[]", "true", "1"].map((options) => `{"stream_options":${options}}`),
])("rejects unsupported extra body %s before sending", async (value) => {
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", value);
  const network = vi.fn(async () => Response.json({ choices: [] }));
  stubGlobal("fetch", network);
  const provider = new OpenAIProvider("vendor/model", { apiKey: "test" });
  await expect(provider.complete("s", [], 128)).rejects.toBeInstanceOf(OpenAIRequestConfigError);
  expect(network).not.toHaveBeenCalled();
});

it.each(["complete", "toolCall"] as const)("omits stream_options from non-streaming %s", async (mode) => {
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", '{"stream_options":{"include_obfuscation":false},"temperature":0.2}');
  const bodies = captureRequests(() => Response.json({ choices: [{ message: { content: "ok" } }] }));
  const provider = new OpenAIProvider("vendor/model", { apiKey: "test" });
  if (mode === "complete") await provider.complete("s", [], 128);
  else await provider.toolCall("s", [], [{ name: "extract", description: "Extract", input_schema: {} }], 128);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]!.temperature).toBe(0.2);
  expect(bodies[0]).not.toHaveProperty("stream_options");
});

it.each([null, { include_usage: true }])("streams with stream_options %j as they are when receipts are off", async (options) => {
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", JSON.stringify({ stream_options: options }));
  const bodies = captureRequests(() => new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
    headers: { "content-type": "text/event-stream" },
  }));
  expect(await new OpenAIProvider("vendor/model", { apiKey: "test" }).stream("s", [], 128)).toBe("ok");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]!.stream_options).toEqual(options);
});

it("keeps other stream options when usage receipts require include_usage", async () => {
  stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", '{"stream_options":{"include_obfuscation":false,"include_usage":false}}');
  stubEnv("LLMWIKI_USAGE_DIRECTORY", process.cwd());
  stubEnv("LLMWIKI_USAGE_EXECUTION_ID", "stream-options");
  // Stop after capturing the request so no receipt is written.
  const bodies = captureRequests(() => Response.json({ error: { message: "test stop" } }, { status: 400 }));
  const provider = new OpenAIProvider("vendor/model", { apiKey: "test" });
  await expect(provider.stream("s", [], 128)).rejects.toThrow("test stop");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]!.stream_options).toEqual({ include_obfuscation: false, include_usage: true });
});
