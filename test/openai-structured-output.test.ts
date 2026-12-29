/**
 * @file test/openai-structured-output.test.ts
 * @description Schema-constrained tool calls for compatible endpoints without
 * function calling must preserve the requested contract and reject unusable
 * responses before a compiler can silently drop extracted concepts. The SDK
 * transport is stubbed; request construction and validation are real.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import { OpenAIProvider } from "../src/providers/openai.js";
import type { LLMTool } from "../src/utils/provider.js";
import { restoreEnv, stubEnv } from "./stubs.js";

const tool: LLMTool = {
  name: "extract_concepts", description: "Extract concepts",
  input_schema: { type: "object", properties: { concepts: { type: "array", minItems: 1,
    items: { type: "string" } } }, required: ["concepts"], additionalProperties: false },
};
const good = JSON.stringify({ concepts: ["Idempotency"] });

/** Replace the SDK transport with one canned response; return the spy. */
function transport(provider: OpenAIProvider, response: unknown) {
  const create = mock(async (_request: Record<string, unknown>) => response);
  Reflect.get(provider, "client").chat.completions.create = create;
  return create;
}

/** A well-formed chat completion. */
function completion(content: string | null = good, finish = "stop", refusal: string | null = null) {
  return { choices: [{ finish_reason: finish, message: { content, refusal } }] };
}

/** Run one successful schema-mode tool call and return the request it sent. */
async function sentRequest(): Promise<Record<string, unknown>> {
  const provider = structured();
  const create = transport(provider, completion());
  expect(await provider.toolCall("system", [], [tool], 1024)).toBe(good);
  return create.mock.calls[0][0];
}

/** Construct the schema-mode dialect. */
function structured(): OpenAIProvider {
  return new OpenAIProvider("extract-model", { apiKey: "extract-key", toolMode: "json_schema" });
}

afterEach(() => restoreEnv());

describe("OpenAI-compatible structured tool output", () => {
  it("sends the original schema without function tools and returns valid JSON", async () => {
    const request = await sentRequest();
    expect(request.response_format).toEqual({ type: "json_schema",
      json_schema: { name: tool.name, schema: tool.input_schema, strict: false } });
    expect(request).not.toHaveProperty("tools");
    expect(request).not.toHaveProperty("tool_choice");
  });

  it("keeps required function tools by default", async () => {
    const provider = new OpenAIProvider("base", { apiKey: "base-key" });
    const create = transport(provider, completion());
    await provider.toolCall("system", [], [tool], 1024);
    const request = create.mock.calls[0][0];
    expect(request).toMatchObject({ tool_choice: "required", tools: [{ type: "function" }] });
    expect(request).not.toHaveProperty("response_format");
  });

  it.each([[[]], [[tool, tool]]])("requires exactly one schema tool before transport", async (tools) => {
    const provider = structured();
    const create = transport(provider, completion());
    await expect(provider.toolCall("system", [], tools, 1024)).rejects.toMatchObject({ nonRetryable: true });
    expect(create).not.toHaveBeenCalled();
  });

  it.each(["length", "content_filter", "tool_calls"])("rejects %s termination", async (finish) => {
    const provider = structured();
    transport(provider, completion(good, finish));
    await expect(provider.toolCall("system", [], [tool], 1024)).rejects.toMatchObject({ nonRetryable: true });
  });

  it.each(["not json", "{}", '{"concepts":[]}', '{"concepts":[7]}', '{"concepts":["ok"],"extra":true}'])(
    "rejects malformed or schema-invalid content: %s", async (content) => {
      const provider = structured();
      transport(provider, completion(content));
      await expect(provider.toolCall("system", [], [tool], 1024)).rejects.toMatchObject({ nonRetryable: true });
    },
  );

  it("rejects a refusal even when content is valid, without echoing it", async () => {
    const provider = structured();
    transport(provider, completion(good, "stop", "private refusal text"));
    const failure = await provider.toolCall("system", [], [tool], 1024).catch((error) => error);
    expect(failure).toMatchObject({ nonRetryable: true });
    expect(String(failure.message)).not.toContain("private refusal text");
  });

  it.each([null, {}, { choices: [null] }, { choices: [{}] }, { choices: [{ finish_reason: "stop", message: null }] }])(
    "rejects a malformed successful envelope without retry: %j", async (envelope) => {
      const provider = structured();
      transport(provider, envelope);
      await expect(provider.toolCall("system", [], [tool], 1024)).rejects.toMatchObject({ nonRetryable: true });
    },
  );

  it("does not attach a schema to prose requests", async () => {
    const provider = structured();
    const create = transport(provider, completion("Written page"));
    expect(await provider.complete("system", [], 1024)).toBe("Written page");
    expect(create.mock.calls[0][0]).not.toHaveProperty("response_format");
  });

  it("never inherits the writer's extra body, including response_format", async () => {
    stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", '{"tenant_meta":"writer-only","response_format":{"type":"text"}}');
    const request = await sentRequest();
    expect(request).not.toHaveProperty("tenant_meta");
    expect(request.response_format).toMatchObject({ type: "json_schema" });
  });

  it("does not parse a malformed extra body on the extraction route", async () => {
    stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", "not json");
    const provider = structured();
    transport(provider, completion());
    expect(await provider.toolCall("system", [], [tool], 1024)).toBe(good);
  });

  it("leaves extra-body response_format alone in function mode", async () => {
    stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", '{"response_format":{"type":"text"}}');
    const provider = new OpenAIProvider("base", { apiKey: "base-key" });
    const create = transport(provider, completion());
    await provider.toolCall("system", [], [tool], 1024);
    expect(create.mock.calls[0][0]).toHaveProperty("response_format", { type: "text" });
  });
});
