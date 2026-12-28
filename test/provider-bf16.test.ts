/**
 * Tests for the BF16 LLM provider.
 * Covers base URL, gateway isolation, fail-closed embeddings, provider
 * selection, model override, missing/blank keys, and stubbed chat/tool requests.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { Bf16Provider } from "../src/providers/bf16.js";
import { OpenAICompatibleGateway } from "../src/providers/openai-compatible-gateway.js";
import { BF16_BASE_URL, PROVIDER_MODELS } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { restoreEnv, restoreGlobals, stubEnv, stubGlobal } from "./stubs.js";

const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-uncensored";

describe("Bf16Provider", () => {
  it("extends OpenAICompatibleGateway with the bf16.ai base URL", () => {
    const provider = new Bf16Provider(PROVIDER_MODELS.bf16, "bf16-test-key");
    expect(provider).toBeInstanceOf(OpenAICompatibleGateway);
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(BF16_BASE_URL);
    expect(BF16_BASE_URL).toBe("https://api.bf16.ai/v1");
  });

  it("fails closed on embed() and embedBatch()", async () => {
    const provider = new Bf16Provider(PROVIDER_MODELS.bf16, "bf16-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("BF16 provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("BF16 provider does not support embeddings");
  });
});

describe("BF16 provider selection and HTTP boundary", () => {
  afterEach(() => {
    restoreGlobals();
    restoreEnv();
  });

  it("selects Bf16Provider with the default model and honors LLMWIKI_MODEL", () => {
    stubEnv("LLMWIKI_PROVIDER", "bf16");
    stubEnv("BF16_API_KEY", "bf16-test-key");
    stubEnv("LLMWIKI_MODEL", undefined);
    const provider = getProvider();
    expect(provider).toBeInstanceOf(Bf16Provider);
    expect(Reflect.get(provider, "model")).toBe(DEFAULT_MODEL);
    expect(resolveActiveModelId()).toBe(DEFAULT_MODEL);

    stubEnv("LLMWIKI_MODEL", "bf16/auto:coding");
    expect(Reflect.get(getProvider(), "model")).toBe("bf16/auto:coding");
    expect(resolveActiveModelId()).toBe("bf16/auto:coding");
  });

  it.each([undefined, "", "   "])("rejects an absent or blank BF16_API_KEY: %j", (apiKey) => {
    stubEnv("LLMWIKI_PROVIDER", "bf16");
    stubEnv("BF16_API_KEY", apiKey);
    expect(() => getProvider()).toThrow("BF16_API_KEY");
  });

  it("sends complete() and toolCall() to api.bf16.ai with the BF16 key and model", async () => {
    stubEnv("LLMWIKI_PROVIDER", "bf16");
    stubEnv("BF16_API_KEY", "bf16-test-key");
    stubEnv("LLMWIKI_MODEL", DEFAULT_MODEL);
    const seen: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      seen.push({ url: String(url), auth: new Headers(init.headers).get("authorization"), body });
      if (body.tool_choice === "required") {
        return Response.json({
          choices: [{ message: { role: "assistant", tool_calls: [{ id: "call_1", type: "function", function: { name: "extract", arguments: '{"concepts":["Wiki"]}' } }] } }],
        });
      }
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    });

    const provider = getProvider();
    expect(await provider.complete("System", [{ role: "user", content: "Hi" }], 32)).toBe("ok");
    const toolResult = await provider.toolCall("Extract", [{ role: "user", content: "Text" }], [
      { name: "extract", description: "Extract concepts", input_schema: { type: "object", properties: {} } },
    ], 64);
    expect(toolResult).toBe('{"concepts":["Wiki"]}');
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ url: "https://api.bf16.ai/v1/chat/completions", auth: "Bearer bf16-test-key" });
    expect(seen[0]!.body.model).toBe(DEFAULT_MODEL);
    expect(seen[1]!.body.tool_choice).toBe("required");
  });
});
