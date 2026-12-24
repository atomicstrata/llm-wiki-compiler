/**
 * @file test/split-model-workflow.test.ts
 * @description Dedicated extraction routing through the real compiler, OpenAI
 * SDK and HTTP. Three loopback servers (extraction, writing, embeddings) catch
 * a credential crossover, a header leak, a role crossover, or a silent fallback
 * that unit spies on the factory would conceal.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../src/compiler/index.js";
import { makeCompileProjectRoot } from "./fixtures/compile-project.js";
import { recordingServer, type RecordingServer } from "./fixtures/split-model-server.js";
import { restoreEnv, stubEnv } from "./stubs.js";

let root: string;
let extract: RecordingServer;
let writer: RecordingServer;
let embed: RecordingServer;

/** Point every role at its own server with its own credential. */
function configureRoles(): void {
  const config: Record<string, string> = {
    LLMWIKI_PROVIDER: "openai", LLMWIKI_MODEL: "writer-model", OPENAI_API_KEY: "writer-key",
    OPENAI_BASE_URL: writer.baseURL, OPENAI_EMBEDDINGS_BASE_URL: embed.baseURL,
    OPENAI_EMBEDDINGS_API_KEY: "embed-key", LLMWIKI_EMBEDDING_MODEL: "embed-model",
    LLMWIKI_EXTRACTION_MODEL: "extract-model-v1", LLMWIKI_EXTRACTION_BASE_URL: extract.baseURL,
    LLMWIKI_EXTRACTION_API_KEY: "extract-key",
  };
  for (const [key, value] of Object.entries(config)) stubEnv(key, value);
}

beforeEach(async () => {
  root = await makeCompileProjectRoot({ dirSuffix: "extraction-split", sourceFile: "alpha.md" });
  [extract, writer, embed] = await Promise.all([recordingServer(), recordingServer(), recordingServer()]);
  configureRoles();
  spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await Promise.all([extract.close(), writer.close(), embed.close(), rm(root, { recursive: true, force: true })]);
  restoreEnv();
});

describe("dedicated extraction through real HTTP", () => {
  it("sends each role only to its own endpoint with its own credential", async () => {
    const result = await compileAndReport(root);
    expect(result.errors).toEqual([]);
    expect(extract.requests).toHaveLength(1);
    expect(extract.requests[0]).toMatchObject({ authorization: "Bearer extract-key",
      body: { model: "extract-model-v1", response_format: { json_schema: { name: "extract_concepts" } } } });
    expect(extract.requests[0].body).not.toHaveProperty("tools");
    for (const request of writer.requests) {
      expect(request.authorization).toBe("Bearer writer-key");
      expect(request.body.model).toBe("writer-model");
    }
    expect(writer.requests.length).toBeGreaterThan(0);
    expect(embed.requests.length).toBeGreaterThan(0);
    for (const request of embed.requests) expect(request.authorization).toBe("Bearer embed-key");
  });

  it("stamps the writing model on pages, not the extractor", async () => {
    await compileAndReport(root);
    const page = await readFile(path.join(root, "wiki/concepts/idempotency.md"), "utf8");
    expect(page).toContain("writer-model");
    expect(page).not.toContain("extract-model-v1");
  });

  it("strips SDK-inherited headers and account metadata from the extraction request only", async () => {
    stubEnv("OPENAI_CUSTOM_HEADERS", "aUtHoRiZaTiOn: Bearer inherited-secret\nX-Api-Key: vendor-secret\nCookie: session");
    stubEnv("OPENAI_ADMIN_KEY", "admin-secret");
    stubEnv("OPENAI_ORG_ID", "org-secret");
    stubEnv("OPENAI_PROJECT_ID", "project-secret");
    expect((await compileAndReport(root)).errors).toEqual([]);
    const headers = extract.requests[0].headers;
    expect(headers.authorization).toBe("Bearer extract-key");
    for (const name of ["x-api-key", "cookie", "openai-organization", "openai-project"]) {
      expect(headers).not.toHaveProperty(name);
    }
    expect(JSON.stringify(headers)).not.toContain("secret");
  });

  it("keeps the writer's SDK-inherited headers on the writing request", async () => {
    stubEnv("OPENAI_CUSTOM_HEADERS", "X-Api-Key: vendor-secret");
    await compileAndReport(root);
    expect(writer.requests[0].headers["x-api-key"]).toBe("vendor-secret");
  });

  it("keeps writer-only extensions on the writer and out of the extraction request", async () => {
    stubEnv("LLMWIKI_OPENAI_EXTRA_BODY", '{"tenant_meta":"writer-tenant","vendor_token":"writer-extra-secret","response_format":{"type":"text"}}');
    expect((await compileAndReport(root)).errors).toEqual([]);
    expect(extract.requests).toHaveLength(1);
    const sent = extract.requests[0];
    expect(sent.authorization).toBe("Bearer extract-key");
    expect(sent.body).toMatchObject({ model: "extract-model-v1", response_format: { type: "json_schema", json_schema: { name: "extract_concepts" } } });
    expect(Object.keys(sent.body).sort()).not.toContain("tenant_meta");
    expect(JSON.stringify(sent)).not.toContain("writer-tenant");
    expect(JSON.stringify(sent)).not.toContain("writer-extra-secret");
    expect(writer.requests.length).toBeGreaterThan(0);
    for (const request of writer.requests) {
      expect(request.authorization).toBe("Bearer writer-key");
      expect(request.body).toMatchObject({ tenant_meta: "writer-tenant", vendor_token: "writer-extra-secret" });
    }
  });

  it("makes no model call when sources are unchanged", async () => {
    await compileAndReport(root);
    const counts = [extract.requests.length, writer.requests.length];
    expect((await compileAndReport(root)).compiled).toBe(0);
    expect([extract.requests.length, writer.requests.length]).toEqual(counts);
  });

  it.each(["length", "schema"])("publishes nothing and does not fall back after %s extraction failure", async (failure) => {
    if (failure === "length") extract.behavior.finishReason = "length";
    else extract.behavior.extractionContent = '{"concepts":"not-an-array"}';
    await expect(compileAndReport(root)).rejects.toMatchObject({ nonRetryable: true });
    expect(await readdir(path.join(root, "wiki/concepts"))).toEqual([]);
    expect(extract.requests).toHaveLength(1);
    expect(writer.requests).toHaveLength(0);
  });
});

describe("ordinary provider routing is unchanged without the extraction settings", () => {
  it("extracts on the writing provider with function tools", async () => {
    for (const name of ["LLMWIKI_EXTRACTION_MODEL", "LLMWIKI_EXTRACTION_BASE_URL", "LLMWIKI_EXTRACTION_API_KEY"]) {
      stubEnv(name, undefined);
    }
    await compileAndReport(root).catch(() => undefined);
    expect(extract.requests).toHaveLength(0);
    expect(writer.requests[0].body.tools?.[0].function.name).toBe("extract_concepts");
    expect(writer.requests[0].body).not.toHaveProperty("response_format");
  });
});
