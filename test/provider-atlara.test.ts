/**
 * Tests for the Atlara LLM provider.
 * Covers constructor behavior, the default base URL, and the embed() fail-closed stubs.
 */

import { describe, it, expect } from "bun:test";
import { AtlaraProvider } from "../src/providers/atlara.js";
import { PROVIDER_MODELS, ATLARA_BASE_URL } from "../src/utils/constants.js";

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
