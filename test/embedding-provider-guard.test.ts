/**
 * @file test/embedding-provider-guard.test.ts
 * @description The embedding provider is validated at the DOOR (issue #154).
 *
 * `getEmbeddingProvider()` is reached from inside retrieval and from inside the
 * compile write pass, and a throw from there behaves differently on every
 * surface: `llmwiki query` exits 1, context retrieval degrades to lexical, and
 * compile swallows it, bumps the pending-embeddings attempt counter, and
 * quarantines the affected pages after five tries. A misspelled variable name
 * must not be able to cause any of that, so `ensureProviderAvailable` — which
 * every entry point already calls before doing work — owns the check.
 *
 * These tests exercise the guard, not the factory: the factory's own behaviour
 * is covered by `test/embedding-provider.test.ts`.
 */

import { describe, it, expect, afterEach } from "bun:test";
import {
  ensureCompileProviderAvailable,
  ensureProviderAvailable,
  ProviderUnavailableError,
  UnknownProviderError,
} from "../src/utils/provider-guard.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";

const { setEnv, restore } = createEnvSnapshot([
  "LLMWIKI_PROVIDER",
  "LLMWIKI_EMBEDDING_PROVIDER",
  "LLMWIKI_EMBEDDINGS",
  "OPENAI_API_KEY",
  "OPENAI_EMBEDDINGS_API_KEY",
  "OPENAI_EMBEDDINGS_BASE_URL",
  "VOYAGE_API_KEY",
  "ANTHROPIC_API_KEY",
  "RUNCRATE_API_KEY",
  "MORSE_API_KEY",
  "WORLDROUTER_API_KEY",
  "NODECODE_API_KEY",
  "ATLARA_API_KEY",
  "HOPSCOTCH_API_KEY",
  "STRAITLY_API_KEY",
  "TRUSTEDROUTER_API_KEY",
  "SIDEHOP_API_KEY",
]);

afterEach(restore);

describe("ensureProviderAvailable — embedding provider override", () => {
  it("rejects a name that cannot serve embeddings, listing the valid ones", () => {
    setEnv({ LLMWIKI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", LLMWIKI_EMBEDDING_PROVIDER: "copilot" });
    expect(() => ensureProviderAvailable()).toThrow(UnknownProviderError);
    expect(() => ensureProviderAvailable()).toThrow(/anthropic.*claude-agent.*openai.*ollama/s);
  });

  it("rejects a misspelled name instead of silently defaulting it", () => {
    // The failure this prevents: falling through to the anthropic default made
    // query report "the index was built with a different model" — a confident,
    // wrong diagnosis of what is really a typo.
    setEnv({ LLMWIKI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", LLMWIKI_EMBEDDING_PROVIDER: "openAI" });
    expect(() => ensureProviderAvailable()).toThrow(UnknownProviderError);
  });

  it("rejects a capable provider whose credential is missing", () => {
    setEnv({ LLMWIKI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k", LLMWIKI_EMBEDDING_PROVIDER: "openai" });
    expect(() => ensureProviderAvailable()).toThrow(ProviderUnavailableError);
    expect(() => ensureProviderAvailable()).toThrow(/OPENAI_API_KEY/);
  });

  it("accepts a dedicated embeddings key", () => {
    setEnv({
      LLMWIKI_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "k",
      LLMWIKI_EMBEDDING_PROVIDER: "openai",
      OPENAI_EMBEDDINGS_API_KEY: "sk-embed",
    });
    expect(() => ensureProviderAvailable()).not.toThrow();
  });

  it("accepts a self-hosted endpoint with no key at all", () => {
    setEnv({
      LLMWIKI_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "k",
      LLMWIKI_EMBEDDING_PROVIDER: "openai",
      OPENAI_EMBEDDINGS_BASE_URL: "http://localhost:8000/v1",
    });
    expect(() => ensureProviderAvailable()).not.toThrow();
  });
});

describe("ensureProviderAvailable — the default path stays soft", () => {
  it("does not require an embedding credential when the override is unset", () => {
    // Anthropic embeddings go to Voyage; a missing VOYAGE_API_KEY degrades to
    // lexical ranking and is documented as doing so. Promoting that to a hard
    // failure here would break every project relying on it.
    setEnv({ LLMWIKI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" });
    expect(() => ensureProviderAvailable()).not.toThrow();
  });

  it("still enforces the chat provider's own credential", () => {
    setEnv({ LLMWIKI_PROVIDER: "openai" });
    expect(() => ensureProviderAvailable()).toThrow(ProviderUnavailableError);
  });

  it("checks the embedding override before the chat provider", () => {
    // Both are broken; the embedding problem is the one named, so a user fixing
    // errors top-down is not told to fix the chat key first and then hit this.
    setEnv({ LLMWIKI_PROVIDER: "openai", LLMWIKI_EMBEDDING_PROVIDER: "minimax" });
    expect(() => ensureProviderAvailable()).toThrow(/LLMWIKI_EMBEDDING_PROVIDER/);
  });
});

/** Chat-only gateway providers whose embed() fails closed, with the key each one needs. */
const CHAT_ONLY_GATEWAYS = [
  { provider: "runcrate", keyVar: "RUNCRATE_API_KEY" },
  { provider: "morse", keyVar: "MORSE_API_KEY" },
  { provider: "worldrouter", keyVar: "WORLDROUTER_API_KEY" },
  { provider: "nodecode", keyVar: "NODECODE_API_KEY" },
  { provider: "atlara", keyVar: "ATLARA_API_KEY" },
  { provider: "hopscotch", keyVar: "HOPSCOTCH_API_KEY" },
  { provider: "straitly", keyVar: "STRAITLY_API_KEY" },
  { provider: "trustedrouter", keyVar: "TRUSTEDROUTER_API_KEY" },
  { provider: "kunavo", keyVar: "KUNAVO_API_KEY" },
  { provider: "sidehop", keyVar: "SIDEHOP_API_KEY" },
] as const;

for (const { provider, keyVar } of CHAT_ONLY_GATEWAYS) {
  describe(`${provider} chat provider — embeddings need their own backend`, () => {
    it("rejects the default configuration before a refresh can consume retry attempts", () => {
      setEnv({ LLMWIKI_PROVIDER: provider, [keyVar]: "k" });
      expect(() => ensureCompileProviderAvailable()).toThrow(/LLMWIKI_EMBEDDING_PROVIDER/);
      expect(() => ensureProviderAvailable()).toThrow(/LLMWIKI_EMBEDDING_PROVIDER/);
    });

    it("accepts disabled embeddings and an explicit supported backend", () => {
      setEnv({ LLMWIKI_PROVIDER: provider, [keyVar]: "k", LLMWIKI_EMBEDDINGS: "off" });
      expect(() => ensureCompileProviderAvailable()).not.toThrow();
      setEnv({ LLMWIKI_PROVIDER: provider, [keyVar]: "k", LLMWIKI_EMBEDDINGS: undefined, LLMWIKI_EMBEDDING_PROVIDER: "ollama" });
      expect(() => ensureCompileProviderAvailable()).not.toThrow();
    });
  });
}

describe("ensureCompileProviderAvailable — disabled refreshes", () => {
  it("accepts codex-agent without an embedding backend", () => {
    setEnv({ LLMWIKI_PROVIDER: "codex-agent", LLMWIKI_EMBEDDINGS: "off" });
    expect(() => ensureCompileProviderAvailable()).not.toThrow();
    expect(() => ensureProviderAvailable()).toThrow(/LLMWIKI_EMBEDDING_PROVIDER/);
  });

  it("honours a caller-level embeddings opt-out", () => {
    setEnv({ LLMWIKI_PROVIDER: "codex-agent" });
    expect(() => ensureCompileProviderAvailable(false)).not.toThrow();
  });

  it("still validates the chat provider", () => {
    setEnv({ LLMWIKI_PROVIDER: "openai", LLMWIKI_EMBEDDINGS: "off" });
    expect(() => ensureCompileProviderAvailable()).toThrow(/OPENAI_API_KEY/);
  });

  it("ignores an unusable embedding override only for compile", () => {
    setEnv({
      LLMWIKI_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "k",
      LLMWIKI_EMBEDDING_PROVIDER: "minimax",
      LLMWIKI_EMBEDDINGS: "off",
    });
    expect(() => ensureCompileProviderAvailable()).not.toThrow();
    expect(() => ensureProviderAvailable()).toThrow(UnknownProviderError);
  });
});
