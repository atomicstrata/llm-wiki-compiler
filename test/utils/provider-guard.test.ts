import { describe, it, expect, afterEach } from "bun:test";
import { ensureProviderAvailable, ProviderUnavailableError, UnknownProviderError } from "../../src/utils/provider-guard.js";

/** Call ensureProviderAvailable() and return the caught error, or throw if it does not throw. */
function catchGuardError(): unknown {
  try {
    ensureProviderAvailable();
    throw new Error("did not throw");
  } catch (e) {
    return e;
  }
}

/** Assert the error is a ProviderUnavailableError with the given provider and return it. */
function assertUnavailableError(e: unknown, provider: string): ProviderUnavailableError {
  expect(e).toBeInstanceOf(ProviderUnavailableError);
  const err = e as ProviderUnavailableError;
  expect(err.code).toBe("provider_unavailable");
  expect(err.provider).toBe(provider);
  return err;
}

describe("ensureProviderAvailable error taxonomy", () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it("throws ProviderUnavailableError with structured fields when creds missing", () => {
    process.env.LLMWIKI_PROVIDER = "anthropic";
    delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN;
    const err = assertUnavailableError(catchGuardError(), "anthropic");
    expect(err.missing).toContain("ANTHROPIC_API_KEY");
    expect(err.missing.length).toBeGreaterThan(0);
  });

  it("throws ProviderUnavailableError for a non-anthropic provider missing its key", () => {
    process.env.LLMWIKI_PROVIDER = "openai";
    delete process.env.OPENAI_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "openai");
    expect(err.missing).toContain("OPENAI_API_KEY");
  });

  it("throws ProviderUnavailableError naming RUNCRATE_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "runcrate";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.RUNCRATE_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "runcrate");
    expect(err.missing).toContain("RUNCRATE_API_KEY");
  });

  it("accepts the runcrate provider when RUNCRATE_API_KEY is set", () => {
    process.env.LLMWIKI_PROVIDER = "runcrate";
    process.env.RUNCRATE_API_KEY = "runcrate-test-key";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    expect(() => ensureProviderAvailable()).not.toThrow();
  });

  it("throws ProviderUnavailableError naming MORSE_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "morse";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.MORSE_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "morse");
    expect(err.missing).toContain("MORSE_API_KEY");
  });

  it("accepts the morse provider when MORSE_API_KEY is set", () => {
    process.env.LLMWIKI_PROVIDER = "morse";
    process.env.MORSE_API_KEY = "morse-test-key";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    expect(() => ensureProviderAvailable()).not.toThrow();
  });

  it("throws ProviderUnavailableError naming WORLDROUTER_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "worldrouter";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.WORLDROUTER_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "worldrouter");
    expect(err.missing).toContain("WORLDROUTER_API_KEY");
  });

  it("accepts the worldrouter provider when WORLDROUTER_API_KEY is set", () => {
    process.env.LLMWIKI_PROVIDER = "worldrouter";
    process.env.WORLDROUTER_API_KEY = "worldrouter-test-key";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    expect(() => ensureProviderAvailable()).not.toThrow();
  });

  it("throws ProviderUnavailableError naming NODECODE_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "nodecode";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.NODECODE_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "nodecode");
    expect(err.missing).toContain("NODECODE_API_KEY");
  });

  it("accepts the nodecode provider when NODECODE_API_KEY is set", () => {
    process.env.LLMWIKI_PROVIDER = "nodecode";
    process.env.NODECODE_API_KEY = "sk-nc-test-key";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    expect(() => ensureProviderAvailable()).not.toThrow();
  });

  it("throws ProviderUnavailableError naming ATLARA_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "atlara";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.ATLARA_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "atlara");
    expect(err.missing).toContain("ATLARA_API_KEY");
  });

  it("accepts the atlara provider when ATLARA_API_KEY is set", () => {
    process.env.LLMWIKI_PROVIDER = "atlara";
    process.env.ATLARA_API_KEY = "atlara-test-key";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    expect(() => ensureProviderAvailable()).not.toThrow();
  });

  it("throws ProviderUnavailableError naming HOPSCOTCH_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "hopscotch";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.HOPSCOTCH_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "hopscotch");
    expect(err.missing).toContain("HOPSCOTCH_API_KEY");
  });

  it("throws ProviderUnavailableError naming STRAITLY_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "straitly";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.STRAITLY_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "straitly");
    expect(err.missing).toContain("STRAITLY_API_KEY");
  });

  it("throws ProviderUnavailableError naming TRUSTEDROUTER_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "trustedrouter";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.TRUSTEDROUTER_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "trustedrouter");
    expect(err.missing).toContain("TRUSTEDROUTER_API_KEY");
  });

  it("requires the Kunavo key even when OpenAI credentials exist", () => {
    process.env.LLMWIKI_PROVIDER = "kunavo";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    process.env.OPENAI_API_KEY = "unrelated-key";
    process.env.KUNAVO_API_KEY = "  ";
    expect(assertUnavailableError(catchGuardError(), "kunavo").missing).toEqual(["KUNAVO_API_KEY"]);
  });

  it("throws ProviderUnavailableError naming SIDEHOP_API_KEY when it is missing", () => {
    process.env.LLMWIKI_PROVIDER = "sidehop";
    process.env.LLMWIKI_EMBEDDING_PROVIDER = "ollama";
    delete process.env.SIDEHOP_API_KEY;
    const err = assertUnavailableError(catchGuardError(), "sidehop");
    expect(err.missing).toContain("SIDEHOP_API_KEY");
  });

  it("throws ProviderUnavailableError with both Atlas Cloud key aliases when missing", () => {
    process.env.LLMWIKI_PROVIDER = "atlas-cloud";
    delete process.env.ATLASCLOUD_API_KEY;
    delete process.env.ATLAS_CLOUD_API_KEY;

    const err = assertUnavailableError(catchGuardError(), "atlascloud");

    expect(err.missing).toContain("ATLASCLOUD_API_KEY");
    expect(err.missing).toContain("ATLAS_CLOUD_API_KEY");
  });

  it("accepts ATLAS_CLOUD_API_KEY for Atlas Cloud provider aliases", () => {
    process.env.LLMWIKI_PROVIDER = "atlas";
    process.env.ATLAS_CLOUD_API_KEY = "atlas-test-key";

    expect(() => ensureProviderAvailable()).not.toThrow();
  });

  it("throws UnknownProviderError for an unsupported provider", () => {
    process.env.LLMWIKI_PROVIDER = "bogus";
    const e = catchGuardError();
    expect(e).toBeInstanceOf(UnknownProviderError);
    const err = e as UnknownProviderError;
    expect(err.code).toBe("unknown_provider");
    expect(err.provider).toBe("bogus");
    expect(err.supported).toContain("anthropic");
  });
});
