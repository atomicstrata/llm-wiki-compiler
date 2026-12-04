/**
 * Tests for the WorldRouter LLM provider.
 * Covers constructor behavior, the default base URL, and the embed() fail-closed stubs.
 */

import { describe, it, expect } from "bun:test";
import { WorldRouterProvider } from "../src/providers/worldrouter.js";
import { PROVIDER_MODELS, WORLDROUTER_BASE_URL } from "../src/utils/constants.js";

describe("WorldRouterProvider", () => {
  it("constructs without throwing when given a key and model", () => {
    expect(() => new WorldRouterProvider(PROVIDER_MODELS.worldrouter, "worldrouter-test-key")).not.toThrow();
  });

  it("uses the WorldRouter OpenAI-compatible base URL", () => {
    const provider = new WorldRouterProvider(PROVIDER_MODELS.worldrouter, "worldrouter-test-key");
    const clientBaseURL = Reflect.get(Reflect.get(provider, "client"), "baseURL") as string;
    expect(clientBaseURL).toBe(WORLDROUTER_BASE_URL);
    expect(WORLDROUTER_BASE_URL).toBe("https://inference-api.worldrouter.ai/v1");
  });

  it("throws on embed() with a helpful message", async () => {
    const provider = new WorldRouterProvider(PROVIDER_MODELS.worldrouter, "worldrouter-test-key");

    await expect(provider.embed("hello")).rejects.toThrow(
      "WorldRouter provider does not support embeddings",
    );
  });

  it("throws on embedBatch() the same way", async () => {
    const provider = new WorldRouterProvider(PROVIDER_MODELS.worldrouter, "worldrouter-test-key");

    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow(
      "WorldRouter provider does not support embeddings",
    );
  });
});
