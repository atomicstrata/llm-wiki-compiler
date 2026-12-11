/**
 * Tests for the Nodecode LLM provider.
 * Covers constructor behavior, the default base URL, fail-closed embedding
 * stubs, and factory/model resolution through `getProvider()`.
 */

import { describe, it, expect, afterEach } from "bun:test";
import { NodecodeProvider } from "../src/providers/nodecode.js";
import { getProvider, resolveActiveModelId } from "../src/utils/provider.js";
import { PROVIDER_MODELS, NODECODE_BASE_URL } from "../src/utils/constants.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

const { setEnv, restore } = createEnvSnapshot([
  "LLMWIKI_PROVIDER",
  "LLMWIKI_MODEL",
  "NODECODE_API_KEY",
]);

afterEach(restore);

describe("NodecodeProvider", () => {
  it("constructs without throwing when given a key and model", () => {
    expect(() => new NodecodeProvider(PROVIDER_MODELS.nodecode, "sk-nc-test-key")).not.toThrow();
  });

  it("uses the Nodecode OpenAI-compatible base URL", () => {
    const provider = new NodecodeProvider(PROVIDER_MODELS.nodecode, "sk-nc-test-key");
    const clientBaseURL = Reflect.get(Reflect.get(provider, "client"), "baseURL") as string;
    expect(clientBaseURL).toBe(NODECODE_BASE_URL);
    expect(NODECODE_BASE_URL).toBe("https://api.nodecode.ai/v1");
  });

  it("throws on embed() and embedBatch() with routing guidance", async () => {
    const provider = new NodecodeProvider(PROVIDER_MODELS.nodecode, "sk-nc-test-key");

    await expect(provider.embed("hello")).rejects.toThrow(
      "Nodecode provider does not support embeddings",
    );
    await expect(provider.embedBatch(["a", "b"])).rejects.toThrow(
      "Nodecode provider does not support embeddings",
    );
  });

  it("resolves via getProvider() and honors LLMWIKI_MODEL", () => {
    setEnv({ LLMWIKI_PROVIDER: "nodecode", NODECODE_API_KEY: "sk-nc-test-key", LLMWIKI_MODEL: undefined });
    const provider = getProvider();
    expect(provider).toBeInstanceOf(NodecodeProvider);
    expect(Reflect.get(provider, "model")).toBe("nodecode-cyber-v1");
    expect(resolveActiveModelId()).toBe(PROVIDER_MODELS.nodecode);

    setEnv({ LLMWIKI_PROVIDER: "nodecode", NODECODE_API_KEY: "sk-nc-test-key", LLMWIKI_MODEL: "nodecode-cyber-v1-custom" });
    expect(Reflect.get(getProvider(), "model")).toBe("nodecode-cyber-v1-custom");
    expect(resolveActiveModelId()).toBe("nodecode-cyber-v1-custom");
  });

  it("throws when NODECODE_API_KEY is missing or blank", () => {
    setEnv({ LLMWIKI_PROVIDER: "nodecode", NODECODE_API_KEY: undefined });
    expect(() => getProvider()).toThrow("NODECODE_API_KEY");

    setEnv({ LLMWIKI_PROVIDER: "nodecode", NODECODE_API_KEY: "   " });
    expect(() => getProvider()).toThrow("NODECODE_API_KEY");
  });
});
