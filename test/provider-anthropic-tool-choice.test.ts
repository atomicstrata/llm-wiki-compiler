/**
 * Anthropic tool selection against a real HTTP boundary.
 * Verifies the `tool_choice` the provider sends for structured calls, which
 * models such as Claude Sonnet 5.5 reject when it is forced. No API key or
 * remote service is required.
 */
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { restoreEnv, stubEnv } from "./stubs.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { listenLoopback, closeLoopback } from "./fixtures/loopback-http.js";

const TOOL_RESPONSE = {
  id: "msg_1", type: "message", role: "assistant", model: "claude-test", stop_reason: "tool_use",
  content: [{ type: "tool_use", id: "toolu_1", name: "extract_concepts", input: { concepts: [] } }],
  usage: { input_tokens: 10, output_tokens: 3 },
};
const TOOLS = [{ name: "extract_concepts", description: "Extract supported concepts",
  input_schema: { type: "object", properties: { concepts: { type: "array" } }, required: ["concepts"] } }];

describe("Anthropic tool selection", () => {
  let server: Server;
  let baseURL: string;
  let requestBodies: Record<string, unknown>[];
  let responseBody: unknown;

  beforeEach(async () => {
    requestBodies = [];
    responseBody = TOOL_RESPONSE;
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requestBodies.push(JSON.parse(Buffer.concat(chunks).toString()));
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(responseBody));
    });
    baseURL = await listenLoopback(server);
  });

  afterEach(async () => {
    restoreEnv();
    await closeLoopback(server);
  });

  async function sentToolChoice(): Promise<unknown> {
    const provider = new AnthropicProvider("claude-test", { apiKey: "test-key", baseURL });
    const result = await provider.toolCall("Extract", [{ role: "user", content: "Facts" }], TOOLS, 128);
    expect(JSON.parse(result)).toEqual({ concepts: [] });
    return requestBodies[0].tool_choice;
  }

  it("forces a tool call by default", async () => {
    stubEnv("LLMWIKI_ANTHROPIC_TOOL_CHOICE", undefined);
    expect(await sentToolChoice()).toEqual({ type: "any" });
  });

  it("sends auto for models that reject forced selection", async () => {
    stubEnv("LLMWIKI_ANTHROPIC_TOOL_CHOICE", "auto");
    expect(await sentToolChoice()).toEqual({ type: "auto" });
  });

  it("refuses a text-only reply in auto mode instead of returning it as a result", async () => {
    stubEnv("LLMWIKI_ANTHROPIC_TOOL_CHOICE", "auto");
    responseBody = { ...TOOL_RESPONSE, stop_reason: "end_turn", content: [{ type: "text", text: "No concepts here." }] };
    const provider = new AnthropicProvider("claude-test", { apiKey: "test-key", baseURL });
    await expect(provider.toolCall("Extract", [{ role: "user", content: "Facts" }], TOOLS, 128))
      .rejects.toThrow("did not contain a requested tool call");
  });

  it("refuses a call to a tool that was not requested in auto mode", async () => {
    stubEnv("LLMWIKI_ANTHROPIC_TOOL_CHOICE", "auto");
    responseBody = { ...TOOL_RESPONSE, content: [{ type: "tool_use", id: "toolu_2", name: "other_tool", input: {} }] };
    const provider = new AnthropicProvider("claude-test", { apiKey: "test-key", baseURL });
    await expect(provider.toolCall("Extract", [{ role: "user", content: "Facts" }], TOOLS, 128))
      .rejects.toThrow("did not contain a requested tool call");
  });

  it("rejects an unknown value before any request", () => {
    stubEnv("LLMWIKI_ANTHROPIC_TOOL_CHOICE", "required");
    expect(() => new AnthropicProvider("claude-test", { apiKey: "test-key", baseURL }))
      .toThrow("LLMWIKI_ANTHROPIC_TOOL_CHOICE must be any or auto");
    expect(requestBodies).toEqual([]);
  });
});
