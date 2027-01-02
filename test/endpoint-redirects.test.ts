/**
 * @file Requests to a gateway, to Ollama or to a configured OpenAI-compatible
 * endpoint never follow a redirect. Loopback servers stand in for the endpoint
 * and for the address it points to, and the target must see no request.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { buildProvider, type LLMProvider } from "../src/utils/provider.js";
import { classifyEmbeddingError, embedTextBatch } from "../src/utils/embeddings-batch.js";
import { getExtractionProvider } from "../src/utils/extraction-provider.js";
import { callClaude } from "../src/utils/llm.js";
import { isRedirectRefusal } from "../src/providers/endpoint-redirects.js";
import { redirectServers, REQUEST_ID, type RedirectServers } from "./fixtures/redirect-servers.js";
import { restoreEnv, restoreGlobals, stubEnv, stubGlobal } from "./stubs.js";

const MESSAGES = [{ role: "user" as const, content: "private question" }];
const TOOL = { name: "extract", description: "Extract", input_schema: { type: "object" } };
const MAX_TOKENS = 16;

/** Every kind of request a provider sends, with the path each one uses. */
const requestKinds = [
  ["a completion", "/v1/chat/completions", (provider: LLMProvider) => provider.complete("system", MESSAGES, MAX_TOKENS)],
  ["a stream", "/v1/chat/completions", (provider: LLMProvider) => provider.stream("system", MESSAGES, MAX_TOKENS)],
  ["a tool call", "/v1/chat/completions", (provider: LLMProvider) => provider.toolCall("system", MESSAGES, [TOOL], MAX_TOKENS)],
  ["an embedding", "/v1/embeddings", (provider: LLMProvider) => provider.embed("text")],
  ["a batch of embeddings", "/v1/embeddings", (provider: LLMProvider) => provider.embedBatch!(["text", "more"])],
] as const;

let servers: RedirectServers;

/** The error that `request` fails with. */
async function errorOf(request: Promise<unknown>): Promise<Error> {
  const error = await request.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  return error as Error;
}

/** Its message. */
const failureOf = async (request: Promise<unknown>): Promise<string> => (await errorOf(request)).message;

/** The endpoint got exactly `requests` and the redirect target got none. */
function expectNotFollowed(...requests: string[]): void {
  expect(servers.endpoint.requests).toEqual(requests);
  expect(servers.target.requests).toEqual([]);
}

beforeEach(async () => {
  servers = await redirectServers();
  const baseURL = `${servers.endpoint.origin}/v1`;
  stubEnv("LLMWIKI_PROVIDER", "openai");
  stubEnv("OPENAI_API_KEY", "test-key");
  stubEnv("OPENAI_BASE_URL", baseURL);
  stubEnv("OLLAMA_HOST", `${servers.endpoint.origin}/prefix/v1`);
  for (const name of ["OPENAI_EMBEDDINGS_BASE_URL", "OPENAI_EMBEDDINGS_API_KEY", "OLLAMA_EMBEDDINGS_HOST",
    "LLMWIKI_MODEL", "LLMWIKI_OPENAI_EXTRA_BODY"]) stubEnv(name, undefined);
});

afterEach(async () => {
  restoreEnv();
  restoreGlobals();
  await servers?.close();
});

describe("requests to a configured OpenAI-compatible endpoint", () => {
  it.each(requestKinds)("%p is not redirected", async (_kind, path, send) => {
    const message = await failureOf(send(buildProvider("openai")));
    expect(message).toStartWith("307 ");
    expect(message).toContain(servers.target.origin);
    expect(message).toContain("set OPENAI_BASE_URL to the final API base URL");
    expectNotFollowed(`POST ${path}`);
  });

  it("names the embeddings setting when embeddings have their own endpoint", async () => {
    stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:9/v1");
    stubEnv("OPENAI_EMBEDDINGS_BASE_URL", `${servers.endpoint.origin}/v1`);
    stubEnv("OPENAI_EMBEDDINGS_API_KEY", "embeddings-key");
    expect(await failureOf(buildProvider("openai").embed("text"))).toContain("set OPENAI_EMBEDDINGS_BASE_URL to");
    expectNotFollowed("POST /v1/embeddings");
  });

  it("covers embeddings that only have their own key", async () => {
    stubEnv("OPENAI_EMBEDDINGS_API_KEY", "embeddings-key");
    expect(await failureOf(buildProvider("openai").embed("text"))).toContain("set OPENAI_BASE_URL to");
    expectNotFollowed("POST /v1/embeddings");
  });

  it.each(["ATLASCLOUD_BASE_URL", "ATLAS_CLOUD_BASE_URL"])("names %p when it set the Atlas Cloud URL", async (setting) => {
    for (const name of ["ATLASCLOUD_BASE_URL", "ATLAS_CLOUD_BASE_URL"]) stubEnv(name, undefined);
    stubEnv("ATLASCLOUD_API_KEY", "atlas-key");
    stubEnv(setting, `${servers.endpoint.origin}/v1`);
    const request = buildProvider("atlascloud").complete("system", MESSAGES, MAX_TOKENS);
    expect(await failureOf(request)).toContain(`set ${setting} to`);
    expectNotFollowed("POST /v1/chat/completions");
  });

  it("covers the dedicated extraction endpoint", async () => {
    stubEnv("LLMWIKI_EXTRACTION_MODEL", "extract-model");
    stubEnv("LLMWIKI_EXTRACTION_BASE_URL", `${servers.endpoint.origin}/v1`);
    stubEnv("LLMWIKI_EXTRACTION_API_KEY", "extract-key");
    const message = await failureOf(getExtractionProvider().toolCall("system", MESSAGES, [TOOL], MAX_TOKENS));
    expect(message).toContain("set LLMWIKI_EXTRACTION_BASE_URL to");
    expect(message).not.toContain(servers.endpoint.origin);
    expectNotFollowed("POST /v1/chat/completions");
  });
});

describe("requests to Ollama", () => {
  it.each(requestKinds)("%p is not redirected", async (kind, path, send) => {
    const message = await failureOf(send(buildProvider("ollama")));
    expect(message).toStartWith("307 ");
    expect(message).toContain(servers.target.origin);
    expect(message).toContain("set OLLAMA_HOST to the final address");
    expect(message).toContain("ending in /v1");
    expectNotFollowed(`POST /prefix${kind === "a tool call" ? "/api/chat" : path}`);
  });

  it("names the embeddings setting when embeddings have their own host", async () => {
    stubEnv("OLLAMA_EMBEDDINGS_HOST", `${servers.endpoint.origin}/v1`);
    expect(await failureOf(buildProvider("ollama").embed("text"))).toContain("set OLLAMA_EMBEDDINGS_HOST to");
    expectNotFollowed("POST /v1/embeddings");
  });
});

describe("a refused redirect is final", () => {
  it.each([301, 302, 303, 307, 308])("sends one request for status %p", async (status) => {
    servers.behavior.status = status;
    expect(await failureOf(callClaude({ system: "system", messages: MESSAGES }))).toStartWith(`${status} `);
    expectNotFollowed("POST /v1/chat/completions");
  });

  it("sends one native Ollama request", async () => {
    stubEnv("LLMWIKI_PROVIDER", "ollama");
    await failureOf(callClaude({ system: "system", messages: MESSAGES, tools: [TOOL] }));
    expectNotFollowed("POST /prefix/api/chat");
  });

  it("does not repeat embeddings when the target's name looks like a network failure", async () => {
    servers.behavior.location = "https://network.example/v1/embeddings";
    const message = await failureOf(embedTextBatch(buildProvider("openai"), ["one", "two"], 2));
    expect(message).toContain("https://network.example");
    expectNotFollowed("POST /v1/embeddings");
  });
});

describe("how a refusal is told apart", () => {
  it("keeps the request id of the server's answer", async () => {
    const error = await errorOf(buildProvider("openai").complete("system", MESSAGES, MAX_TOKENS));
    expect(error).toMatchObject({ status: 307, requestID: REQUEST_ID });
  });

  it("is not an authentication failure when the target's name looks like one", async () => {
    servers.behavior.location = "https://unauthorized.example/v1";
    expect(classifyEmbeddingError(await errorOf(buildProvider("openai").embed("text")))).toBe("unknown");
  });

  it("is not assumed for a server failure with the same code", () => {
    expect(isRedirectRefusal({ status: 502, code: "redirect_refused" })).toBe(false);
    expect(isRedirectRefusal({ status: 307, code: "redirect_refused" })).toBe(true);
  });

  it("survives a redirect whose body breaks off", async () => {
    let requests = 0;
    stubGlobal("fetch", async () => {
      requests += 1;
      const body = new ReadableStream({ start: (controller) => controller.error(new Error("connection lost")) });
      return new Response(body, { status: 307, headers: { location: "https://new.example/v1" } });
    });
    expect(await failureOf(buildProvider("openai").complete("system", MESSAGES, MAX_TOKENS))).toContain("https://new.example");
    expect(requests).toBe(1);
  });
});

describe("what the message shows of the redirect", () => {
  /** The message for one Location header. */
  const messageFor = (location: string | null) => {
    servers.behavior.location = location;
    return failureOf(buildProvider("openai").complete("system", MESSAGES, MAX_TOKENS));
  };

  it("shows only the target's origin", async () => {
    const message = await messageFor("https://user:pass@new.example/token/secret/v1?key=hidden#part");
    expect(message).toContain("to https://new.example.");
    for (const part of ["user", "pass", "secret", "hidden", "part"]) expect(message).not.toContain(part);
  });

  it.each(["/v1/chat/completions/", "/v1/chat/completions", ""])("refuses a redirect on the same server, to %p", async (location) => {
    expect(await messageFor(location)).toContain("a redirect to an address on the same server.");
    expectNotFollowed("POST /v1/chat/completions");
  });

  it("does not take a blob address for the same server", async () => {
    expect(await messageFor(`blob:${servers.endpoint.origin}/id`)).toContain("an address that cannot be used");
  });

  it.each([null, "http://", "ftp://new.example/v1"])("does not repeat the unusable address %p", async (location) => {
    const message = await messageFor(location);
    expect(message).toContain("an address that cannot be used");
    expect(message).not.toContain("new.example");
  });
});
