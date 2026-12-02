/**
 * Tests for the Morse LLM provider.
 * Covers constructor behavior, the default base URL, and the embed() fail-closed stubs.
 */

import { describe, it, expect } from "bun:test";
import { MorseProvider } from "../src/providers/morse.js";
import { PROVIDER_MODELS, MORSE_BASE_URL } from "../src/utils/constants.js";

describe("MorseProvider", () => {
  it("constructs without throwing when given a key and model", () => {
    expect(() => new MorseProvider(PROVIDER_MODELS.morse, "morse-test-key")).not.toThrow();
  });

  it("uses the Morse OpenAI-compatible base URL", () => {
    const provider = new MorseProvider(PROVIDER_MODELS.morse, "morse-test-key");
    const clientBaseURL = Reflect.get(Reflect.get(provider, "client"), "baseURL") as string;
    expect(clientBaseURL).toBe(MORSE_BASE_URL);
    expect(MORSE_BASE_URL).toBe("https://inference.trymorse.ai/v1");
  });

  it("throws on embed() with a helpful message", async () => {
    const provider = new MorseProvider(PROVIDER_MODELS.morse, "morse-test-key");

    await expect(provider.embed("hello")).rejects.toThrow(
      "Morse provider does not support embeddings",
    );
  });

  it("throws on embedBatch() the same way", async () => {
    const provider = new MorseProvider(PROVIDER_MODELS.morse, "morse-test-key");

    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow(
      "Morse provider does not support embeddings",
    );
  });
});
