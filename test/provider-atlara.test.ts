/**
 * Tests for the Atlara LLM provider.
 * Covers constructor behavior, the default base URL, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { AtlaraProvider } from "../src/providers/atlara.js";
import { PROVIDER_MODELS, ATLARA_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("AtlaraProvider", () => {
  it("constructs without throwing when given a key and model", () => {
    expect(() => new AtlaraProvider(PROVIDER_MODELS.atlara, "atlara-test-key")).not.toThrow();
  });

  it("uses the Atlara OpenAI-compatible base URL", () => {
    const provider = new AtlaraProvider(PROVIDER_MODELS.atlara, "atlara-test-key");
    const clientBaseURL = Reflect.get(Reflect.get(provider, "client"), "baseURL") as string;
    expect(clientBaseURL).toBe(ATLARA_BASE_URL);
    expect(ATLARA_BASE_URL).toBe("https://api.atlara.ai/v1");
  });

  it("throws on embed() with a helpful message", async () => {
    const provider = new AtlaraProvider(PROVIDER_MODELS.atlara, "atlara-test-key");

    await expect(provider.embed("hello")).rejects.toThrow(
      "Atlara provider does not support embeddings",
    );
  });

  it("throws on embedBatch() the same way", async () => {
    const provider = new AtlaraProvider(PROVIDER_MODELS.atlara, "atlara-test-key");

    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow(
      "Atlara provider does not support embeddings",
    );
  });
});

describe("Atlara provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "ATLARA_API_KEY"]);
  afterEach(() => env.restore());

  it("selects Atlara's hosted endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "atlara", ATLARA_API_KEY: "atlara-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(AtlaraProvider);
    expect(Reflect.get(provider, "model")).toBe(PROVIDER_MODELS.atlara);
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(ATLARA_BASE_URL);
  });

  it("honors LLMWIKI_MODEL", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "atlara", ATLARA_API_KEY: "atlara-test-key", LLMWIKI_MODEL: "GLM-5.3" });
    expect(Reflect.get(getProvider(), "model")).toBe("GLM-5.3");
    expect(resolveActiveModelId()).toBe("GLM-5.3");
  });

  it.each([undefined, "", " ", "\t\n"])("rejects an absent or blank ATLARA_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "atlara", ATLARA_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("ATLARA_API_KEY");
  });

  it("resolves the default model without needing a key", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "atlara" });
    expect(resolveActiveModelId()).toBe(PROVIDER_MODELS.atlara);
  });
});
