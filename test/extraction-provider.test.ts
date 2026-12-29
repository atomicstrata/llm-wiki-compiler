/**
 * @file test/extraction-provider.test.ts
 * @description Dedicated concept extraction is explicit and credential-isolated.
 * These tests drive the real factory and guard without making network requests.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getExtractionProvider, readExtractionConfig } from "../src/utils/extraction-provider.js";
import { ensureCompileProviderAvailable } from "../src/utils/provider-guard.js";
import { restoreEnv, stubEnv } from "./stubs.js";

const route = {
  LLMWIKI_EXTRACTION_MODEL: "extract-model-v1",
  LLMWIKI_EXTRACTION_BASE_URL: "http://127.0.0.1:8096/v1",
  LLMWIKI_EXTRACTION_API_KEY: "extract-only-key",
};

/** Set a complete, explicit extraction route. */
function configure(): void {
  for (const [key, value] of Object.entries(route)) stubEnv(key, value);
}

beforeEach(() => {
  for (const key of Object.keys(route)) stubEnv(key, undefined);
  stubEnv("LLMWIKI_PROVIDER", "openai");
  stubEnv("LLMWIKI_MODEL", "writer-model");
  stubEnv("OPENAI_API_KEY", "writer-only-key");
  stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:8099/v1");
});
afterEach(() => restoreEnv());

describe("concept extraction provider", () => {
  it("keeps the active provider when no override is set or all are blank", () => {
    stubEnv("LLMWIKI_EXTRACTION_MODEL", "  ");
    expect(readExtractionConfig()).toBeUndefined();
    const provider = getExtractionProvider();
    expect(Reflect.get(provider, "model")).toBe("writer-model");
    expect(Reflect.get(provider, "client").baseURL).toBe("http://127.0.0.1:8099/v1");
  });

  it("uses only the dedicated model, endpoint and credential", () => {
    configure();
    const provider = getExtractionProvider();
    expect(Reflect.get(provider, "model")).toBe(route.LLMWIKI_EXTRACTION_MODEL);
    expect(Reflect.get(provider, "client").baseURL).toBe(route.LLMWIKI_EXTRACTION_BASE_URL);
    expect(Reflect.get(provider, "client").apiKey).toBe("extract-only-key");
  });

  it.each(Object.keys(route))("fails closed when %s is missing, without using the writer key", (missing) => {
    configure();
    stubEnv(missing, "   ");
    expect(() => getExtractionProvider()).toThrow(missing);
    expect(() => getExtractionProvider()).not.toThrow("writer-only-key");
    expect(() => ensureCompileProviderAvailable(false)).toThrow(missing);
  });

  it.each(["not-a-url", "ftp://extract.invalid/v1", "https://user:secret@extract.invalid/v1"])(
    "rejects invalid endpoint %s without echoing it", (endpoint) => {
      configure();
      stubEnv("LLMWIKI_EXTRACTION_BASE_URL", endpoint);
      expect(() => getExtractionProvider()).toThrow("LLMWIKI_EXTRACTION_BASE_URL");
      expect(() => getExtractionProvider()).not.toThrow(endpoint);
    },
  );
});
