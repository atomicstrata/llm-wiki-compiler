/**
 * @file Times a caller sets on a source and on a compile. Two attempts at the
 * same work, made at different real times, must write the same source and send
 * the model the same requests, pages written earlier in the same run included.
 */
import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ingestSource } from "../../src/commands/ingest.js";
import { compileDelta } from "../../src/compiler/delta.js";
import { createWiki, initWiki, runCompilerOperation, SDK_FEATURES, type CompilerOperationModels } from "../../src/index.js";

const INGESTED = "2026-01-31T09:30:00.000Z";
const COMPILED = "2026-02-01T10:00:00.000Z";
const TEXT = "Alpha is a synthetic fixture source about one subject. ".repeat(6);
const SEEDS = { version: 1, seedPages: [{ title: "Overview", kind: "overview", summary: "Everything.", relatedSlugs: ["alpha"] }] };

let folder: string;
beforeEach(async () => { folder = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-record-times-")); });
afterEach(async () => { setSystemTime(); await rm(folder, { recursive: true, force: true }); });

/** Host models that answer the same way every time and record each request in full. */
function recordingModels(requests: string[]): CompilerOperationModels {
  return {
    chat: { provider: "host", model: "writer" },
    embedding: { provider: "host", model: "vectors", dimensions: 2, fingerprint: "a".repeat(64) },
    embeddingBatchSize: 4,
    complete: async (request) => {
      requests.push(JSON.stringify(request));
      if (request.purpose !== "compile.extract-concepts") return "A synthetic page about the fixture source.";
      return JSON.stringify({ withdrawn_slugs: [], concepts: [{ concept: "Alpha", summary: "A fixture.", is_new: true }] });
    },
    embed: async (request) => {
      requests.push(JSON.stringify({ purpose: request.purpose, inputs: request.inputs }));
      return request.inputs.map(() => [1, 0]);
    },
  };
}

/** A new project with a seed page and one source, ingested at the real time `clock`. */
async function project(name: string, clock: string, ingestedAt?: string): Promise<string> {
  setSystemTime(new Date(clock));
  const root = path.join(folder, name);
  const wiki = await initWiki({ root });
  await writeFile(path.join(root, ".llmwiki/schema.json"), JSON.stringify(SEEDS));
  await wiki.ingestText({ title: "Fixture", text: TEXT, source: "label", ingestedAt });
  return root;
}

/** Compile `root` at the real time `clock` and return every request the models got. */
async function requestsOf(root: string, clock: string, compiledAt?: string): Promise<string[]> {
  setSystemTime(new Date(clock));
  const requests: string[] = [];
  await runCompilerOperation({ kind: "compile", root, models: recordingModels(requests), concurrency: 1, compiledAt });
  return requests;
}

const sourceText = (root: string) => readFile(path.join(root, "sources/fixture.md"), "utf8");

describe("two attempts at the same work", () => {
  it("write the same source and send the same requests, seed page included", async () => {
    const first = await project("first", "2026-03-01T00:00:00.000Z", INGESTED);
    const second = await project("second", "2026-04-01T00:00:00.000Z", INGESTED);
    expect(await sourceText(second)).toBe(await sourceText(first));
    expect(await sourceText(first)).toContain(INGESTED);

    const requests = await requestsOf(first, "2026-03-02T00:00:00.000Z", COMPILED);
    expect(requests.filter((request) => request.includes("compile.generate-seed-page"))).toHaveLength(1);
    expect(await requestsOf(second, "2026-04-02T00:00:00.000Z", COMPILED)).toEqual(requests);
    for (const file of ["wiki/index.md", "wiki/concepts/alpha.md", "wiki/concepts/overview.md", ".llmwiki/state.json", ".llmwiki/embeddings.json"]) {
      expect(await readFile(path.join(second, file), "utf8")).toBe(await readFile(path.join(first, file), "utf8"));
    }
  });

  it("send the same requests over a wiki that already has pages", async () => {
    const first = await project("first", "2026-03-01T00:00:00.000Z", INGESTED);
    await requestsOf(first, "2026-03-01T01:00:00.000Z");
    await createWiki({ root: first }).ingestText({ title: "Fixture", text: `${TEXT}More.`, source: "label", ingestedAt: COMPILED });
    const second = path.join(folder, "second");
    await cp(first, second, { recursive: true });
    const requests = await requestsOf(first, "2026-03-02T00:00:00.000Z", COMPILED);
    expect(requests.length).toBeGreaterThan(2);
    expect(await requestsOf(second, "2026-04-02T00:00:00.000Z", COMPILED)).toEqual(requests);
  });

  it("differ when no time is given, as before", async () => {
    const first = await project("first", "2026-03-01T00:00:00.000Z");
    const second = await project("second", "2026-04-01T00:00:00.000Z");
    expect(await sourceText(first)).toContain("2026-03-01T00:00:00.000Z");
    expect(await requestsOf(first, "2026-05-01T00:00:00.000Z")).not.toEqual(await requestsOf(second, "2026-05-01T00:00:00.000Z"));
    expect(await readFile(path.join(first, "wiki/concepts/alpha.md"), "utf8")).toContain("2026-05-01T00:00:00.000Z");
  });
});

describe("a given time", () => {
  it("does not change a source whose content is the same", async () => {
    const root = await project("same", "2026-03-01T00:00:00.000Z", INGESTED);
    const before = await sourceText(root);
    const again = await createWiki({ root }).ingestText({ title: "Fixture", text: TEXT, source: "label", ingestedAt: COMPILED });
    expect(again.writeStatus).toBe("unchanged");
    expect(await sourceText(root)).toBe(before);
  });

  it("is recorded for an ingested file", async () => {
    const file = path.join(folder, "note.md");
    await writeFile(file, TEXT);
    const wiki = await initWiki({ root: path.join(folder, "file") });
    const { filename } = await wiki.ingest({ source: file, ingestedAt: INGESTED });
    expect((await wiki.getSource(filename))?.ingestedAt).toBe(INGESTED);
  });

  const malformed = ["", "yesterday", "2026-01-31", "2026-01-31T09:30:00Z", "2026-01-31T10:30:00.000+01:00", "2026-02-30T09:30:00.000Z", null, 1769851800000];
  it.each(malformed)("is refused when it is %p, and nothing is written", async (bad) => {
    const root = path.join(folder, "bad");
    const wiki = await initWiki({ root });
    const time = bad as string;
    const file = path.join(folder, "note.md");
    await writeFile(file, TEXT);
    await expect(wiki.ingestText({ title: "Fixture", text: TEXT, ingestedAt: time })).rejects.toThrow("ingestedAt must be a UTC time");
    await expect(wiki.ingest({ source: file, ingestedAt: time })).rejects.toThrow("ingestedAt must be a UTC time");
    expect(await readdir(path.join(root, "sources"))).toEqual([]);
    await expect(wiki.compile({ compiledAt: time })).rejects.toThrow("compiledAt must be a UTC time");
    const requests: string[] = [];
    const operation = { kind: "compile", root, models: recordingModels(requests), compiledAt: time } as const;
    await expect(runCompilerOperation(operation)).rejects.toThrow("compiledAt must be a UTC time");
    expect(requests).toEqual([]);
  });

  it("is the one read when the call was made", async () => {
    const wiki = await initWiki({ root: path.join(folder, "changed") });
    const input: { title: string; text: string; ingestedAt?: string } = { title: "Fixture", text: TEXT, ingestedAt: INGESTED };
    const pending = wiki.ingestText(input);
    delete input.ingestedAt;
    expect((await wiki.getSource((await pending).filename))?.ingestedAt).toBe(INGESTED);
    const options: { compiledAt?: string } = { compiledAt: "yesterday" };
    const compiling = wiki.compile(options);
    delete options.compiledAt;
    await expect(compiling).rejects.toThrow("compiledAt must be a UTC time");
  });

  it("is also the one read when an internal entry point was called", async () => {
    const root = path.join(folder, "internal");
    await initWiki({ root });
    const times: { compiledAt?: string; ingestedAt?: string } = { compiledAt: "yesterday", ingestedAt: "yesterday" };
    const pending = Promise.allSettled([compileDelta(root, times), ingestSource(root, path.join(folder, "none.md"), [], times)]);
    delete times.compiledAt;
    delete times.ingestedAt;
    const reasons = (await pending).map((result) => String(result.status === "rejected" && result.reason));
    expect(reasons).toEqual([expect.stringContaining("compiledAt must be a UTC time"), expect.stringContaining("ingestedAt must be a UTC time")]);
  });

  it("is declared, so a host can check before it relies on it", () => {
    expect(SDK_FEATURES).toMatchObject({ ingestedAt: true, compiledAt: true });
  });
});
