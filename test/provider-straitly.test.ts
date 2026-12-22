/**
 * Tests for the Straitly LLM provider.
 * Covers the default base URL, provider selection, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { StraitlyProvider } from "../src/providers/straitly.js";
import { PROVIDER_MODELS, STRAITLY_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("StraitlyProvider", () => {
  it("uses the Straitly OpenAI-compatible base URL", () => {
    const provider = new StraitlyProvider(PROVIDER_MODELS.straitly, "straitly-test-key");
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(STRAITLY_BASE_URL);
    expect(STRAITLY_BASE_URL).toBe("https://api.straitly.ai/v1");
  });

  it("throws on embed() and embedBatch() with a helpful message", async () => {
    const provider = new StraitlyProvider(PROVIDER_MODELS.straitly, "straitly-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("Straitly provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("Straitly provider does not support embeddings");
  });
});

describe("Straitly provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "STRAITLY_API_KEY"]);
  afterEach(() => env.restore());

  it("selects the Straitly endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "straitly", STRAITLY_API_KEY: "straitly-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(StraitlyProvider);
    expect(Reflect.get(provider, "model")).toBe("deepseek/deepseek-v4-1-flash-1017");
    expect(resolveActiveModelId()).toBe("deepseek/deepseek-v4-1-flash-1017");
  });

  it("honors LLMWIKI_MODEL", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "straitly", STRAITLY_API_KEY: "straitly-test-key", LLMWIKI_MODEL: "claude-haiku-5-5" });
    expect(Reflect.get(getProvider(), "model")).toBe("claude-haiku-5-5");
  });

  it.each([undefined, "", " "])("rejects an absent or blank STRAITLY_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "straitly", STRAITLY_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("STRAITLY_API_KEY");
  });
});
