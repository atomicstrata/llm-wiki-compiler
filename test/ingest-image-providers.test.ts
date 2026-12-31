/**
 * Image ingest through each kind of provider, against a loopback model server.
 *
 * Covers the request each API receives, that the usual provider settings are
 * enough, and that a provider or model that cannot read images fails with a
 * clear error and saves nothing. No real model is called.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import ingestImage from "../src/ingest/image.js";
import { runWithProviderOverride } from "../src/utils/provider.js";
import { FixtureProvider } from "./fixtures/fixture-provider.js";
import { createEnvSnapshot } from "./fixtures/env-snapshot.js";
import { useIngestWorkspaces } from "./fixtures/ingest-workspace.js";
import { closeLoopback, listenLoopback } from "./fixtures/loopback-http.js";
import { expectCLIExit, expectCLIFailure, runCLI } from "./fixtures/run-cli.js";

const IMAGE = "not a real picture";
const IMAGE_BASE64 = Buffer.from(IMAGE).toString("base64");
const DESCRIPTION = "# Diagram\n\nA box labelled **Compiler** points to a box labelled Wiki.";
const PROMPT = expect.stringContaining("Extract and transcribe all text");

const { setEnv, restore } = createEnvSnapshot([
  "LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OLLAMA_HOST",
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL",
  "LLMWIKI_OPENAI_EXTRA_BODY", "LLMWIKI_OPENAI_TOKEN_PARAM", "LLMWIKI_OPENAI_REASONING_EFFORT",
]);
const { makeWorkspace } = useIngestWorkspaces("image-provider");
const servers: Server[] = [];

afterEach(async () => {
  restore();
  await Promise.all(servers.splice(0).map(closeLoopback));
});

interface SeenRequest { url?: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }

/** Start a model server that gives every request the same reply and records what it was sent. */
async function modelServer(reply: unknown, status = 200): Promise<{ url: string; seen: SeenRequest[] }> {
  const seen: SeenRequest[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    seen.push({ url: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
  servers.push(server);
  return { url: await listenLoopback(server), seen };
}

const openaiReply = (content: string | null) => ({ id: "r", model: "m", choices: [{ message: { role: "assistant", content } }] });

/** The one user message an OpenAI-compatible endpoint should receive. */
const openaiMessages = (mediaType: string) => [{
  role: "user",
  content: [
    { type: "image_url", image_url: { url: `data:${mediaType};base64,${IMAGE_BASE64}` } },
    { type: "text", text: PROMPT },
  ],
}];

describe("image ingest request", () => {
  it.each([["photo.jpg", "image/jpeg"], ["diagram.png", "image/png"]])("sends %s to an OpenAI-compatible endpoint", async (file, mediaType) => {
    const { url, seen } = await modelServer(openaiReply(DESCRIPTION));
    setEnv({ LLMWIKI_PROVIDER: "openai", LLMWIKI_MODEL: "my-vision-model", OPENAI_API_KEY: "key", OPENAI_BASE_URL: `${url}/v1` });
    const { fixturePath } = await makeWorkspace(file, IMAGE);

    expect(await ingestImage(fixturePath)).toEqual({ title: path.parse(file).name, content: DESCRIPTION });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("/v1/chat/completions");
    expect(seen[0].headers.authorization).toBe("Bearer key");
    expect(seen[0].body).toEqual({ model: "my-vision-model", max_tokens: 2048, messages: openaiMessages(mediaType) });
  });

  it("reaches Ollama without a key", async () => {
    const { url, seen } = await modelServer(openaiReply(DESCRIPTION));
    setEnv({ LLMWIKI_PROVIDER: "ollama", LLMWIKI_MODEL: "llava", OLLAMA_HOST: `${url}/v1` });
    const { fixturePath } = await makeWorkspace("scan.webp", IMAGE);

    expect((await ingestImage(fixturePath)).content).toBe(DESCRIPTION);
    expect(seen[0].body).toEqual({ model: "llava", max_tokens: 2048, messages: openaiMessages("image/webp") });
  });

  it("sends Anthropic the same request as before", async () => {
    const { url, seen } = await modelServer({ id: "r", type: "message", model: "m", content: [{ type: "text", text: DESCRIPTION }] });
    setEnv({ ANTHROPIC_API_KEY: "key", ANTHROPIC_BASE_URL: url, LLMWIKI_MODEL: "claude-test" });
    const { fixturePath } = await makeWorkspace("anim.gif", IMAGE);

    expect((await ingestImage(fixturePath)).content).toBe(DESCRIPTION);
    expect(seen[0].url).toBe("/v1/messages");
    expect(seen[0].body).toEqual({
      model: "claude-test",
      max_tokens: 2048,
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: "image/gif", data: IMAGE_BASE64 } },
        { type: "text", text: PROMPT },
      ] }],
    });
  });
});

describe("image ingest refusals", () => {
  it.each(["offline", "claude-agent", "codex-agent"])("names the provider when %s cannot send images", async (provider) => {
    setEnv({ LLMWIKI_PROVIDER: provider });
    await expect(ingestImage("missing.png")).rejects.toThrow(`Current provider: "${provider}"`);
  });

  it("asks for the missing key before it contacts the endpoint", async () => {
    const { url, seen } = await modelServer(openaiReply(DESCRIPTION));
    setEnv({ LLMWIKI_PROVIDER: "openai", OPENAI_BASE_URL: `${url}/v1` });
    await expect(ingestImage("missing.png")).rejects.toThrow("OPENAI_API_KEY environment variable is required");
    expect(seen).toHaveLength(0);
  });

  it("asks a host's own provider, not the one in the environment", async () => {
    setEnv({ LLMWIKI_PROVIDER: "openai", OPENAI_API_KEY: "key" });
    const host = { provider: new FixtureProvider(), providerName: "host", modelId: "fixture" };
    await expect(runWithProviderOverride(host, () => ingestImage("missing.png"))).rejects.toThrow('Current provider: "host"');
  });
});

describe("llmwiki ingest <image>", () => {
  /** Run the built CLI on an image with the OpenAI provider pointed at `url`. */
  async function ingestWithCLI(url: string) {
    const { cwd, fixturePath } = await makeWorkspace("diagram.png", IMAGE);
    const result = await runCLI(["ingest", fixturePath], cwd, {
      LLMWIKI_PROVIDER: "openai", LLMWIKI_MODEL: "some-model", OPENAI_API_KEY: "key", OPENAI_BASE_URL: `${url}/v1`,
    });
    const saved = await readdir(path.join(cwd, "sources")).catch(() => []);
    return { result, cwd, saved };
  }

  it("saves the description as a Markdown source", async () => {
    const { url } = await modelServer(openaiReply(DESCRIPTION));
    const { result, cwd, saved } = await ingestWithCLI(url);
    expectCLIExit(result, 0);
    expect(saved).toEqual(["diagram.md"]);
    const source = await readFile(path.join(cwd, "sources", "diagram.md"), "utf8");
    expect(source).toContain("sourceType: image");
    expect(source).toContain(DESCRIPTION);
  });

  it("saves nothing when the model refuses images", async () => {
    const { url } = await modelServer({ error: { message: "This model does not support image input" } }, 400);
    const { result, saved } = await ingestWithCLI(url);
    expectCLIFailure(result);
    expect(result.stderr + result.stdout).toContain("This model does not support image input");
    expect(result.stderr + result.stdout).toContain("set LLMWIKI_MODEL to one that can");
    expect(saved).toEqual([]);
  });

  it("saves nothing when the model returns no text", async () => {
    const { url } = await modelServer(openaiReply(null));
    const { result, saved } = await ingestWithCLI(url);
    expectCLIFailure(result);
    expect(saved).toEqual([]);
  });
});
