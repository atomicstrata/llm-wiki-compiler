/**
 * Tests for the AIGROW LLM provider.
 * Covers the default base URL, provider selection, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { AigrowProvider } from "../src/providers/aigrow.js";
import { PROVIDER_MODELS, AIGROW_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("AigrowProvider", () => {
  it("uses the AIGROW OpenAI-compatible base URL", () => {
    const provider = new AigrowProvider(PROVIDER_MODELS.aigrow, "aigrow-test-key");
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(AIGROW_BASE_URL);
    expect(AIGROW_BASE_URL).toBe("https://aigrow.gg/v1");
  });

  it("throws on embed() and embedBatch() with a helpful message", async () => {
    const provider = new AigrowProvider(PROVIDER_MODELS.aigrow, "aigrow-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("AIGROW provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("AIGROW provider does not support embeddings");
  });
});

describe("AIGROW provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "AIGROW_API_KEY"]);
  afterEach(() => env.restore());

  it("selects the AIGROW endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "aigrow", AIGROW_API_KEY: "aigrow-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(AigrowProvider);
    expect(Reflect.get(provider, "model")).toBe("claude-haiku-5.5");
    expect(resolveActiveModelId()).toBe("claude-haiku-5.5");
  });

  it("honors LLMWIKI_MODEL", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "aigrow", AIGROW_API_KEY: "aigrow-test-key", LLMWIKI_MODEL: "gpt-6.2-sol" });
    expect(Reflect.get(getProvider(), "model")).toBe("gpt-6.2-sol");
  });

  it.each([undefined, "", " "])("rejects an absent or blank AIGROW_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "aigrow", AIGROW_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("AIGROW_API_KEY");
  });
});
