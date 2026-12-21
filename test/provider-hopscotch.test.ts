/**
 * Tests for the Hopscotch LLM provider.
 * Covers the default base URL, provider selection, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { HopscotchProvider } from "../src/providers/hopscotch.js";
import { PROVIDER_MODELS, HOPSCOTCH_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("HopscotchProvider", () => {
  it("uses the Hopscotch OpenAI-compatible base URL", () => {
    const provider = new HopscotchProvider(PROVIDER_MODELS.hopscotch, "hopscotch-test-key");
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(HOPSCOTCH_BASE_URL);
    expect(HOPSCOTCH_BASE_URL).toBe("https://api.hopscotchlabs.ai/v1");
  });

  it("throws on embed() and embedBatch() with a helpful message", async () => {
    const provider = new HopscotchProvider(PROVIDER_MODELS.hopscotch, "hopscotch-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("Hopscotch provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("Hopscotch provider does not support embeddings");
  });
});

describe("Hopscotch provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "HOPSCOTCH_API_KEY"]);
  afterEach(() => env.restore());

  it("selects the Hopscotch endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "hopscotch", HOPSCOTCH_API_KEY: "hopscotch-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(HopscotchProvider);
    expect(Reflect.get(provider, "model")).toBe("z-ai/glm-5.3");
    expect(resolveActiveModelId()).toBe("z-ai/glm-5.3");
  });

  it("honors LLMWIKI_MODEL", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "hopscotch", HOPSCOTCH_API_KEY: "hopscotch-test-key", LLMWIKI_MODEL: "anthropic/claude-sonnet-5-5" });
    expect(Reflect.get(getProvider(), "model")).toBe("anthropic/claude-sonnet-5-5");
  });

  it.each([undefined, "", " "])("rejects an absent or blank HOPSCOTCH_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "hopscotch", HOPSCOTCH_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("HOPSCOTCH_API_KEY");
  });
});
