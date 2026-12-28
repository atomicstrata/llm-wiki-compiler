/**
 * Tests for the Voight LLM provider.
 * Covers the default base URL, provider selection, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { VoightProvider } from "../src/providers/voight.js";
import { PROVIDER_MODELS, VOIGHT_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("VoightProvider", () => {
  it("uses the Voight OpenAI-compatible base URL", () => {
    const provider = new VoightProvider(PROVIDER_MODELS.voight, "voight-test-key");
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(VOIGHT_BASE_URL);
    expect(VOIGHT_BASE_URL).toBe("https://gateway.voight.xyz/v1");
  });

  it("throws on embed() and embedBatch() with a helpful message", async () => {
    const provider = new VoightProvider(PROVIDER_MODELS.voight, "voight-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("Voight provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("Voight provider does not support embeddings");
  });
});

describe("Voight provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "VOIGHT_API_KEY"]);
  afterEach(() => env.restore());

  it("selects the Voight endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "voight", VOIGHT_API_KEY: "voight-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(VoightProvider);
    expect(Reflect.get(provider, "model")).toBe("qwen/qwen3.8-27b");
    expect(resolveActiveModelId()).toBe("qwen/qwen3.8-27b");
  });

  it("honors LLMWIKI_MODEL", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "voight", VOIGHT_API_KEY: "voight-test-key", LLMWIKI_MODEL: "z-ai/glm-5.4" });
    expect(Reflect.get(getProvider(), "model")).toBe("z-ai/glm-5.4");
  });

  it.each([undefined, "", " "])("rejects an absent or blank VOIGHT_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "voight", VOIGHT_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("VOIGHT_API_KEY");
  });
});
