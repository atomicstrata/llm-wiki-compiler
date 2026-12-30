/**
 * @file The vector file of a host-driven compile: `binaryEmbeddings` saves it
 * in the smaller binary form and leaves no JSON file behind, and
 * `maxEmbeddingBytes` refuses a file that would be too large before any text
 * is embedded. Without the options the form stays what it was.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createWiki, initWiki, runCompilerOperation, SDK_FEATURES, type CompilerOperationModels } from "../../src/index.js";
import { compilerStoreIsComplete } from "../../src/sdk/compiler-operation-store.js";
import { encodeBinaryStore } from "../../src/utils/embeddings-binary.js";
import { dropSupersededJson } from "../../src/utils/embeddings-remove.js";
import { readStoredEmbeddings } from "../../src/utils/embeddings-storage.js";
import type { EmbeddingStoreV3 } from "../../src/utils/embeddings-store.js";

const DIMENSIONS = 8;
const TOPICS = ["Alpha", "Beta", "Gamma", "Delta"];
const JSON_FILE = "embeddings.json";
const BINARY_FILE = "embeddings.bin";
type Options = { binaryEmbeddings?: boolean; maxEmbeddingBytes?: number };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-host-binary-"));
  const wiki = await initWiki({ root });
  for (const topic of TOPICS) await wiki.ingestText({ title: topic, text: `${topic} évidence about one subject. `.repeat(5) });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Values that a 32-bit float cannot hold exactly, different for every text. */
const vectorOf = (text: string): number[] => [...createHash("sha256").update(text).digest().subarray(0, DIMENSIONS)].map((byte) => (byte + 1) / 300);

/** Host models that turn each source into one page of its own and record what they are asked for. */
function models(calls: string[], embedded: string[] = []): CompilerOperationModels {
  return {
    chat: { provider: "host", model: "writer" },
    embedding: { provider: "host", model: "vectors", dimensions: DIMENSIONS, fingerprint: "a".repeat(64) },
    embeddingBatchSize: 4,
    complete: async (request) => {
      const { purpose } = request;
      calls.push(purpose);
      const source = JSON.stringify(request).split("--- SOURCE DOCUMENT ---").pop()!;
      const topic = TOPICS.find((name) => source.includes(`${name} évidence`));
      if (purpose === "query.select-pages") return JSON.stringify({ pages: ["alpha"], reasoning: "fixture" });
      if (purpose !== "compile.extract-concepts") return `${topic} is a synthetic subject.`;
      return JSON.stringify({ withdrawn_slugs: [], concepts: [{ concept: topic, summary: "A fixture.", is_new: true }] });
    },
    embed: async ({ purpose, inputs }) => { calls.push(purpose); embedded.push(...inputs); return inputs.map(vectorOf); },
  };
}

/** Compile the project in `folder` and return the purposes of the model calls. */
async function compile(options: Options = {}, folder = root): Promise<string[]> {
  const calls: string[] = [];
  await runCompilerOperation({ kind: "compile", root: folder, models: models(calls), ...options });
  return calls;
}

const vectorFiles = async () => (await readdir(path.join(root, ".llmwiki"))).filter((name) => name.startsWith("embeddings")).sort();
const fileOf = (name: string) => path.join(root, ".llmwiki", name);

/** Every stored record, in order, with its vector. */
async function records() {
  const read = await readStoredEmbeddings(root);
  if (read.kind !== "parsed") throw new Error(`no readable store: ${read.kind}`);
  const { entries, chunks = [] } = read.parsed.store as unknown as EmbeddingStoreV3;
  return [...entries, ...chunks];
}

/** Ask the fixture question over the vector file `name`. */
async function ask(name: string) {
  const hash = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex");
  const generation = { indexSha256: await hash(path.join(root, "wiki/index.md")), storeSha256: await hash(fileOf(name)) };
  return runCompilerOperation({ kind: "query", root, models: models([]), generation, question: "What is Alpha?" });
}

const changeAlpha = () => createWiki({ root }).ingestText({ title: "Alpha", text: "Alpha évidence that has changed. ".repeat(5) });

describe("binaryEmbeddings", () => {
  it("saves a first compile as the binary file only", async () => {
    await compile({ binaryEmbeddings: true });
    expect(await vectorFiles()).toEqual([BINARY_FILE]);
  });

  it("converts a JSON store without a model call when nothing changed, and answers from the same pages", async () => {
    await compile();
    expect(await vectorFiles()).toEqual([JSON_FILE]);
    const [before, answered] = [await records(), await ask(JSON_FILE)];

    expect(await compile({ binaryEmbeddings: true })).toEqual([]);
    expect(await vectorFiles()).toEqual([BINARY_FILE]);
    const after = await records();
    const withoutVectors = (all: typeof before) => all.map(({ vector: _vector, ...rest }) => rest);
    expect(withoutVectors(after)).toEqual(withoutVectors(before));
    expect(after.map(({ vector }) => vector)).toEqual(before.map(({ vector }) => vector.map(Math.fround)));
    const { answer, pageIds } = await ask(BINARY_FILE);
    expect({ answer, pageIds }).toEqual({ answer: answered.answer, pageIds: answered.pageIds });
  });

  it("converts a JSON store together with a changed source, embedding only that source's page", async () => {
    await compile();
    await changeAlpha();
    const embedded: string[] = [];
    await runCompilerOperation({ kind: "compile", root, models: models([], embedded), binaryEmbeddings: true });
    expect(embedded).toHaveLength(2);
    expect(embedded.every((text) => text.includes("Alpha"))).toBe(true);
    expect(await vectorFiles()).toEqual([BINARY_FILE]);
    expect(await records()).toHaveLength(TOPICS.length * 2);
  });

  it("removes a JSON file that an earlier switch left next to the binary one", async () => {
    await compile({ binaryEmbeddings: true });
    await writeFile(fileOf(JSON_FILE), "{}");
    await compile({ binaryEmbeddings: true });
    expect(await vectorFiles()).toEqual([BINARY_FILE]);
  });

  it("keeps the JSON file when the binary one cannot be forced to disk", async () => {
    await compile({ binaryEmbeddings: true });
    await writeFile(fileOf(JSON_FILE), "{}");
    await chmod(fileOf(BINARY_FILE), 0o000);
    await expect(dropSupersededJson(root)).rejects.toThrow();
    expect(await vectorFiles()).toEqual([BINARY_FILE, JSON_FILE]);
    await chmod(fileOf(BINARY_FILE), 0o600);
    await dropSupersededJson(root);
    expect(await vectorFiles()).toEqual([BINARY_FILE]);
  });

  it("keeps the JSON file when a directory stands in the binary one's place", async () => {
    await mkdir(fileOf(BINARY_FILE), { recursive: true });
    await writeFile(fileOf(JSON_FILE), "{}");
    await expect(dropSupersededJson(root)).rejects.toThrow();
    expect(await vectorFiles()).toEqual([BINARY_FILE, JSON_FILE]);
  });

  it("rejects and leaves the JSON store as it was when its vectors do not fit the binary form", async () => {
    const tooLargeForFloat32 = 1e39;
    const calls: string[] = [];
    const host = { ...models(calls), embed: async ({ inputs }: { inputs: readonly string[] }) => inputs.map((text) => [tooLargeForFloat32, ...vectorOf(text).slice(1)]) };
    await runCompilerOperation({ kind: "compile", root, models: host });
    const json = await readFile(fileOf(JSON_FILE), "utf8");
    await expect(compile({ binaryEmbeddings: true })).rejects.toMatchObject({ code: "compile_incomplete" });
    expect(await vectorFiles()).toEqual([JSON_FILE]);
    expect(await readFile(fileOf(JSON_FILE), "utf8")).toBe(json);
  });

  it("converts an empty store of the first format", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-host-binary-empty-"));
    try {
      await initWiki({ root: empty });
      await mkdir(path.join(empty, ".llmwiki"), { recursive: true });
      await writeFile(path.join(empty, ".llmwiki", JSON_FILE), JSON.stringify({ version: 1, model: "vectors", dimensions: 2, entries: [] }));
      expect(await compile({ binaryEmbeddings: true, maxEmbeddingBytes: 1000 }, empty)).toEqual([]);
      expect((await readdir(path.join(empty, ".llmwiki"))).filter((name) => name.startsWith("embeddings"))).toEqual([BINARY_FILE]);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it("does not take a store with a chunk but no page for an empty one", async () => {
    const embedding = models([]).embedding;
    const chunk = { pageId: "concepts/gone", title: "Gone", chunkIndex: 0, contentHash: "b".repeat(64), text: "Gone.", vector: vectorOf("Gone."), updatedAt: "2026-01-01T00:00:00.000Z" };
    const empty = { version: 3, model: embedding.model, dimensions: 0, fingerprint: embedding.fingerprint, entries: [], chunks: [] as unknown[] };
    await mkdir(path.join(root, ".llmwiki"), { recursive: true });
    await writeFile(fileOf(JSON_FILE), JSON.stringify(empty));
    expect(await compilerStoreIsComplete(root, embedding)).toBe(true);
    await writeFile(fileOf(JSON_FILE), JSON.stringify({ ...empty, chunks: [chunk] }));
    expect(await compilerStoreIsComplete(root, embedding)).toBe(false);
  });

  it("is not needed again: a binary store stays binary without it", async () => {
    await compile({ binaryEmbeddings: true });
    await changeAlpha();
    await compile();
    expect(await vectorFiles()).toEqual([BINARY_FILE]);
  });
});

describe("maxEmbeddingBytes", () => {
  it("allows a file of exactly that size, and refuses one byte less before anything is embedded", async () => {
    await compile();
    await changeAlpha();
    const json = await readFile(fileOf(JSON_FILE), "utf8");
    const copy = `${root}-copy`;
    await cp(root, copy, { recursive: true });
    try {
      await compile({ binaryEmbeddings: true }, copy);
      const { size } = await stat(path.join(copy, ".llmwiki", BINARY_FILE));
      const refused: string[] = [];
      await expect(runCompilerOperation({ kind: "compile", root, models: models(refused), binaryEmbeddings: true, maxEmbeddingBytes: size - 1 }))
        .rejects.toMatchObject({ name: "CompilerOperationError", code: "embedding_limit_exceeded" });
      expect(refused).toEqual(["compile.extract-concepts", "compile.generate-page"]);
      expect(await vectorFiles()).toEqual([JSON_FILE]);
      expect(await readFile(fileOf(JSON_FILE), "utf8")).toBe(json);
      expect(await compile({ binaryEmbeddings: true, maxEmbeddingBytes: size })).toContain("compile.embed-documents");
      expect((await stat(fileOf(BINARY_FILE))).size).toBe(size);
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  });

  it("also refuses a store that is already too large and has nothing to embed", async () => {
    await compile({ binaryEmbeddings: true });
    const { size } = await stat(fileOf(BINARY_FILE));
    await expect(compile({ binaryEmbeddings: true, maxEmbeddingBytes: size - 1 })).rejects.toMatchObject({ code: "embedding_limit_exceeded" });
    expect(await compile({ binaryEmbeddings: true, maxEmbeddingBytes: size })).toEqual([]);
  });

  it("measures the file itself when it is not written again, whatever its header holds", async () => {
    await compile({ binaryEmbeddings: true });
    const read = await readStoredEmbeddings(root);
    if (read.kind !== "parsed") throw new Error(`no readable store: ${read.kind}`);
    const padded = encodeBinaryStore({ ...read.parsed.store, note: "x".repeat(500) } as unknown as EmbeddingStoreV3);
    await writeFile(fileOf(BINARY_FILE), padded);
    await expect(compile({ binaryEmbeddings: true, maxEmbeddingBytes: padded.byteLength - 1 })).rejects.toMatchObject({ code: "embedding_limit_exceeded" });
    expect(await compile({ binaryEmbeddings: true, maxEmbeddingBytes: padded.byteLength })).toEqual([]);
    expect((await readFile(fileOf(BINARY_FILE))).equals(padded)).toBe(true);
  });

  const invalid = [{ maxEmbeddingBytes: 1000 }, { binaryEmbeddings: false, maxEmbeddingBytes: 1000 }, { binaryEmbeddings: true, maxEmbeddingBytes: 0 },
    { binaryEmbeddings: true, maxEmbeddingBytes: 1.5 }, { binaryEmbeddings: true, maxEmbeddingBytes: "1000" }, { binaryEmbeddings: "yes" }];
  it.each(invalid)("refuses %j before any model call", async (options) => {
    const calls: string[] = [];
    const request = { kind: "compile", root, models: models(calls), ...(options as Options) } as const;
    await expect(runCompilerOperation(request)).rejects.toMatchObject({ code: "operation_invalid" });
    expect(calls).toEqual([]);
  });
});

it("is declared, so a host can check before it relies on it", () => {
  expect(SDK_FEATURES).toMatchObject({ binaryEmbeddings: true, maxEmbeddingBytes: true });
});
