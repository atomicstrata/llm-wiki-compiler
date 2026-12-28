/**
 * Tests for the Sidehop LLM provider.
 * Covers the default base URL, provider selection, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { SidehopProvider } from "../src/providers/sidehop.js";
import { PROVIDER_MODELS, SIDEHOP_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("SidehopProvider", () => {
  it("uses the Sidehop OpenAI-compatible base URL", () => {
    const provider = new SidehopProvider(PROVIDER_MODELS.sidehop, "sidehop-test-key");
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(SIDEHOP_BASE_URL);
    expect(SIDEHOP_BASE_URL).toBe("https://api.sidehop.com/v1");
  });

  it("throws on embed() and embedBatch() with a helpful message", async () => {
    const provider = new SidehopProvider(PROVIDER_MODELS.sidehop, "sidehop-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("Sidehop provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("Sidehop provider does not support embeddings");
  });
});

describe("Sidehop provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "SIDEHOP_API_KEY"]);
  afterEach(() => env.restore());

  it("selects the Sidehop endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "sidehop", SIDEHOP_API_KEY: "sidehop-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(SidehopProvider);
    expect(Reflect.get(provider, "model")).toBe("glm-5.3");
    expect(resolveActiveModelId()).toBe("glm-5.3");
  });

  it("honors LLMWIKI_MODEL", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "sidehop", SIDEHOP_API_KEY: "sidehop-test-key", LLMWIKI_MODEL: "deepseek-v4.1-flash-1214-uncensored" });
    expect(Reflect.get(getProvider(), "model")).toBe("deepseek-v4.1-flash-1214-uncensored");
  });

  it.each([undefined, "", " "])("rejects an absent or blank SIDEHOP_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "sidehop", SIDEHOP_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("SIDEHOP_API_KEY");
  });
});
