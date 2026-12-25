/**
 * Tests for the TrustedRouter LLM provider.
 * Covers the default base URL, the app title header, provider selection, and the embed() fail-closed stubs.
 */

import { afterEach, describe, it, expect } from "bun:test";
import { TrustedRouterProvider } from "../src/providers/trustedrouter.js";
import { PROVIDER_MODELS, TRUSTEDROUTER_BASE_URL } from "../src/utils/constants.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

describe("TrustedRouterProvider", () => {
  it("uses the TrustedRouter OpenAI-compatible base URL", () => {
    const provider = new TrustedRouterProvider(PROVIDER_MODELS.trustedrouter, "trustedrouter-test-key");
    expect(Reflect.get(Reflect.get(provider, "client"), "baseURL")).toBe(TRUSTEDROUTER_BASE_URL);
    expect(TRUSTEDROUTER_BASE_URL).toBe("https://api.trustedrouter.com/v1");
  });

  it("sends the app title with every request", async () => {
    const provider = new TrustedRouterProvider(PROVIDER_MODELS.trustedrouter, "trustedrouter-test-key");
    const { req } = await Reflect.get(provider, "client").buildRequest({ method: "post", path: "/chat/completions" });
    expect(req.headers.get("x-title")).toBe("llmwiki");
  });

  it("throws on embed() and embedBatch() with a helpful message", async () => {
    const provider = new TrustedRouterProvider(PROVIDER_MODELS.trustedrouter, "trustedrouter-test-key");
    await expect(provider.embed("hello")).rejects.toThrow("TrustedRouter provider does not support embeddings");
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow("TrustedRouter provider does not support embeddings");
  });
});

describe("TrustedRouter provider selection", () => {
  const env = createEnvSnapshot(["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "TRUSTEDROUTER_API_KEY"]);
  afterEach(() => env.restore());

  it("selects the TrustedRouter endpoint and default model", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "trustedrouter", TRUSTEDROUTER_API_KEY: "trustedrouter-test-key" });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(TrustedRouterProvider);
    expect(Reflect.get(provider, "model")).toBe("deepseek/deepseek-v4-flash");
    expect(resolveActiveModelId()).toBe("deepseek/deepseek-v4-flash");
  });

  it("honors LLMWIKI_MODEL", () => {
    env.setEnv({ LLMWIKI_PROVIDER: "trustedrouter", TRUSTEDROUTER_API_KEY: "trustedrouter-test-key", LLMWIKI_MODEL: "anthropic/claude-sonnet-5.5" });
    expect(Reflect.get(getProvider(), "model")).toBe("anthropic/claude-sonnet-5.5");
  });

  it.each([undefined, "", " "])("rejects an absent or blank TRUSTEDROUTER_API_KEY: %j", (apiKey) => {
    env.setEnv({ LLMWIKI_PROVIDER: "trustedrouter", TRUSTEDROUTER_API_KEY: apiKey });
    expect(() => getProvider()).toThrow("TRUSTEDROUTER_API_KEY");
  });
});
