/**
 * @file The most new pages one `runCompilerOperation` compile can take: a
 * compile over it is refused before the first page is requested, or, when only
 * the vectors are too many, before any text is embedded. Never at the end.
 */
import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, runCompilerOperation, type CompilerOperationError, type CompilerOperationModels } from "../../src/index.js";
import { MAX_PENDING_EMBEDDING_IDS } from "../../src/utils/constants.js";
import { CompilerModelScope } from "../../src/sdk/compiler-model-scope.js";
import { requireHostRoomForPages } from "../../src/utils/embeddings-page-limit.js";
import { loadPendingEmbeddings, writePendingEmbeddings } from "../../src/utils/pending-embeddings.js";
import { fullEmbeddingMarker } from "../fixtures/embedding-marker-capacity.js";
import { hostModels } from "./host-models.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-page-limit-"));
  const wiki = await initWiki({ root });
  await wiki.ingestText({ title: "Alpha", text: "Alpha evidence about many subjects. ".repeat(4) });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Compile with one concept for each of `names`; the outcome and the purpose of every model call. */
async function compile(names: readonly string[], options: { rebuildSources?: string[] } = {}) {
  const calls: string[] = [];
  const host = hostModels(calls);
  const concepts = names.map((concept) => ({ concept, summary: "A fixture.", is_new: true }));
  const models: CompilerOperationModels = {
    ...host,
    complete: async (request) => {
      const text = await host.complete(request);
      return request.purpose === "compile.extract-concepts" ? JSON.stringify({ concepts }) : text;
    },
    embed: async (request) => { calls.push(request.purpose); return host.embed(request); },
  };
  const error = await runCompilerOperation({ kind: "compile", root, models, ...options }).then(() => undefined, (reason: unknown) => reason);
  return { calls, error };
}

const names = (count: number, padding = ""): string[] => Array.from({ length: count }, (_, i) => `Subject ${padding}${i}`);

it("refuses more new pages than one compile can take before the first page is requested", async () => {
  const { calls, error } = await compile(names(MAX_PENDING_EMBEDDING_IDS + 1));
  expect(error).toMatchObject({
    name: "CompilerOperationError", code: "page_limit_exceeded",
    pageLimit: { pages: MAX_PENDING_EMBEDDING_IDS + 1, maxPages: MAX_PENDING_EMBEDDING_IDS },
  });
  expect(calls).toEqual(["compile.extract-concepts"]);
});

it("counts the room long page names take", async () => {
  const count = MAX_PENDING_EMBEDDING_IDS - 1;
  const { calls, error } = await compile(names(count, "long ".repeat(20)));
  expect(error).toMatchObject({ code: "page_limit_exceeded", pageLimit: { pages: count } });
  expect((error as { pageLimit: { maxPages: number } }).pageLimit.maxPages).toBeLessThan(count);
  expect(calls).toEqual(["compile.extract-concepts"]);
});

it("counts pages that only need new vectors, before any text is embedded", async () => {
  await compile(["Alpha"]);
  const store = await readFile(path.join(root, "wiki/concepts/alpha.md"), "utf8");
  const count = MAX_PENDING_EMBEDDING_IDS + 1;
  await Promise.all(Array.from({ length: count }, (_, i) => writeFile(path.join(root, `wiki/concepts/more-${i}.md`), store.replace(/^title: .*$/m, `title: More ${i}`))));
  const { calls, error } = await compile([]);
  expect(error).toMatchObject({ code: "page_limit_exceeded", pageLimit: { pages: count, maxPages: count - 1 } });
  expect(calls).toEqual([]);
});

it("names the most pages that fit, whatever their order", async () => {
  const long = Array.from({ length: 1_800 }, (_, i) => `concepts/${"long".repeat(60)}${i}`);
  const short = Array.from({ length: 3_200 }, (_, i) => `concepts/s${i}`);
  const scope = new CompilerModelScope({ kind: "compile", root, models: hostModels([]) });
  const error = await scope.run(async () => requireHostRoomForPages([...long, ...short])).then(() => undefined, (reason: unknown) => reason);
  expect((error as CompilerOperationError).pageLimit!.maxPages).toBeGreaterThan(short.length);
});

it("compiles when the earlier work can make room", async () => {
  await writePendingEmbeddings(root, fullEmbeddingMarker("count", 0));
  const { calls, error } = await compile(["Alpha"]);
  expect(error).toBeUndefined();
  expect(calls).toContain("compile.embed-documents");
  expect(await loadPendingEmbeddings(root)).toEqual([]);
});

it("accepts a page written again as it was, with its current vectors, although the list has no room for them", async () => {
  expect((await compile(["Alpha"])).error).toBeUndefined();
  await writePendingEmbeddings(root, fullEmbeddingMarker("count", 1));
  const { calls, error } = await compile(["Alpha"], { rebuildSources: ["alpha.md"] });
  expect(error).toBeUndefined();
  expect(calls).toEqual(["compile.extract-concepts", "compile.generate-page"]);
});

it("leaves an ordinary compile alone, which embeds the other pages next time", () => {
  const pageIds = fullEmbeddingMarker("count", 0).map(({ pageId }) => pageId);
  expect(() => requireHostRoomForPages([...pageIds, "concepts/one-more"])).not.toThrow();
});
