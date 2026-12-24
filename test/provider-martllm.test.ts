/**
 * Tests for the MartLLM LLM provider.
 * Covers the default base URL, provider selection, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { MartLLMProvider } from "../src/providers/martllm.js";
import { PROVIDER_MODELS, MARTLLM_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("MartLLMProvider", () => {
  it("uses the MartLLM OpenAI-compatible base URL", () => {
    const provider = new MartLLMProvider(PROVIDER_MODELS.martllm, "martllm-test-key");
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(MARTLLM_BASE_URL);
    expect(MARTLLM_BASE_URL).toBe("https://api.martllm.com/v1");
  });

  it("throws on embed() and embedBatch() with a helpful message", async () => {
    const provider = new MartLLMProvider(PROVIDER_MODELS.martllm, "martllm-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("MartLLM provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("MartLLM provider does not support embeddings");
  });
});

describe("MartLLM provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "MARTLLM_API_KEY"]);
  afterEach(() => env.restore());

  it("selects the MartLLM endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "martllm", MARTLLM_API_KEY: "martllm-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(MartLLMProvider);
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(MARTLLM_BASE_URL);
    expect(resolveActiveModelId()).toBe(PROVIDER_MODELS.martllm);
    expect(PROVIDER_MODELS.martllm).toBe("z-ai/glm-5.3");
  });

  it("honors LLMWIKI_MODEL for the client and the active model id", () => {
    const override = "deepseek/deepseek-v4-flash";
    env.setEnv({ LLMWIKI_PROVIDER: "martllm", MARTLLM_API_KEY: "martllm-test-key", LLMWIKI_MODEL: override });
    expect([Reflect.get(getProvider(), "model"), resolveActiveModelId()]).toEqual([override, override]);
  });

  it.each([undefined, "", " "])("rejects an absent or blank MARTLLM_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "martllm", MARTLLM_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("MARTLLM_API_KEY");
  });
});
