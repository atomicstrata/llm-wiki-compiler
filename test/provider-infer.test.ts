/**
 * Tests for the Infer LLM provider.
 * Covers the default base URL, provider selection, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { InferProvider } from "../src/providers/infer.js";
import { PROVIDER_MODELS, INFER_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("InferProvider", () => {
  it("uses the Infer OpenAI-compatible base URL", () => {
    const provider = new InferProvider(PROVIDER_MODELS.infer, "infer-test-key");
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(INFER_BASE_URL);
    expect(INFER_BASE_URL).toBe("https://infer.flow7.org/v1");
  });

  it("throws on embed() and embedBatch() with a helpful message", async () => {
    const provider = new InferProvider(PROVIDER_MODELS.infer, "infer-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("Infer provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("Infer provider does not support embeddings");
  });
});

describe("Infer provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "INFER_API_KEY"]);
  afterEach(() => env.restore());

  it("selects the Infer endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "infer", INFER_API_KEY: "infer-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(InferProvider);
    expect(Reflect.get(provider, "model")).toBe("infer/claude-opus-5-5:low-cost");
    expect(resolveActiveModelId()).toBe("infer/claude-opus-5-5:low-cost");
  });

  it("honors LLMWIKI_MODEL", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "infer", INFER_API_KEY: "infer-test-key", LLMWIKI_MODEL: "infer/gpt-6.3-astra:low-cost" });
    expect(Reflect.get(getProvider(), "model")).toBe("infer/gpt-6.3-astra:low-cost");
  });

  it.each([undefined, "", " "])("rejects an absent or blank INFER_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "infer", INFER_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("INFER_API_KEY");
  });
});
