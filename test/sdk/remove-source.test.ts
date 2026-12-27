/**
 * @file `wiki.removeSource`: the source, its originals and every page written
 * from it are gone when the call returns, without any model or embedding call;
 * what it leaves is named; and a removal that stopped anywhere is finished by
 * calling it again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createWiki, initWiki, runCompilerOperation, type Wiki } from "../../src/index.js";
import * as indexgen from "../../src/compiler/indexgen.js";
import * as embeddingStore from "../../src/utils/embeddings-store.js";
import * as stateFile from "../../src/utils/state.js";
import * as pageDelete from "../../src/wiki/delete-page.js";
import { compileCounting, evidenceOf, hostModels, SOURCE_NAMES } from "./host-models.js";

const SEEDS = { version: 1, seedPages: [{ title: "Overview", kind: "overview", summary: "Everything.", relatedSlugs: ["shared"] }] };
const configuredProvider = process.env.LLMWIKI_PROVIDER;
let root: string;
let wiki: Wiki;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-remove-source-"));
  // Any use of a configured provider fails loudly.
  process.env.LLMWIKI_PROVIDER = "unusable-fixture-provider";
  wiki = await initWiki({ root });
  await writeFile(path.join(root, ".llmwiki/schema.json"), JSON.stringify(SEEDS));
  for (const title of SOURCE_NAMES) await wiki.ingestText({ title, text: evidenceOf(title) });
  await compile();
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (configuredProvider === undefined) delete process.env.LLMWIKI_PROVIDER;
  else process.env.LLMWIKI_PROVIDER = configuredProvider;
  await rm(root, { recursive: true, force: true });
});

const compile = () => compileCounting(root);

/** Project files, other than the activity log, whose text matches `text`, whatever its case. */
async function filesNaming(text: string): Promise<string[]> {
  const names = await readdir(root, { recursive: true, withFileTypes: true });
  const files = names.filter((entry) => entry.isFile() && entry.name !== "log.md").map((entry) => path.join(entry.parentPath, entry.name));
  const found: string[] = [];
  for (const file of files) if ((await readFile(file, "latin1")).toLowerCase().includes(text)) found.push(path.relative(root, file).split(path.sep).join("/"));
  return found.sort();
}

const REMOVED = {
  id: "gamma.md", sourceDeleted: true, pagesRemoved: ["concepts/gamma"], pagesToRebuild: ["concepts/shared", "concepts/overview"],
  proposalsRemoved: [], stillNaming: { pages: [], proposals: [] },
};

describe("wiki.removeSource", () => {
  it("leaves nothing of the source, and the next compile writes the shared pages from the rest", async () => {
    expect(await filesNaming("gamma")).not.toEqual([]);
    expect(await wiki.removeSource("gamma.md")).toEqual(REMOVED);
    expect(await filesNaming("gamma")).toEqual([]);
    expect(await compile()).toEqual(["compile.generate-page", "compile.generate-seed-page"]);
    expect(await filesNaming("gamma")).toEqual([]);
    const shared = await readFile(path.join(root, "wiki/concepts/shared.md"), "utf8");
    expect(shared.split("---").pop()).toBe("\n\nThis page has [[alpha|Alpha]] evidence and [[beta|Beta]] evidence.\n");
    expect(await wiki.removeSource("gamma.md")).toBeNull();
  });

  it("lets the next compile clear what another source's summary said of it", async () => {
    await appendFile(path.join(root, "sources/alpha.md"), "\nMore alpha evidence.\n");
    const models = hostModels([]);
    const complete: typeof models.complete = async (request) => {
      const answer = await models.complete(request);
      return typeof answer === "string" ? answer.replaceAll("A fixture.", "Unlike Gamma.") : answer;
    };
    await runCompilerOperation({ kind: "compile", root, models: { ...models, complete } });
    const removed = await wiki.removeSource("gamma.md");
    expect(await filesNaming("unlike gamma")).toContain("wiki/concepts/alpha.md");
    expect(await compile()).toEqual(["compile.generate-page", "compile.generate-seed-page"]);
    expect(await filesNaming("unlike gamma")).toEqual([]);
    // The text of that page also names it. That stays, and is reported.
    expect(removed?.stillNaming.pages).toEqual(["concepts/alpha"]);
  });

  it("removes the last source of a project", async () => {
    for (const name of ["alpha.md", "beta.md", "gamma.md"]) expect((await wiki.removeSource(name))?.id).toBe(name);
    expect((await readdir(path.join(root, "wiki/concepts"))).filter((name) => name.endsWith(".md"))).toEqual([]);
    expect(await filesNaming("evidence")).toEqual([]);
  });

  it("finishes what deleteSource began", async () => {
    await wiki.deleteSource("gamma.md");
    expect(await wiki.removeSource("gamma.md")).toEqual({ ...REMOVED, sourceDeleted: false });
    expect(await filesNaming("gamma")).toEqual([]);
  });

  it("clears the orphaned pages a compile left of a source that is gone", async () => {
    await wiki.deleteSource("gamma.md");
    await compile();
    expect(await wiki.removeSource("gamma.md")).toEqual({ ...REMOVED, sourceDeleted: false, pagesToRebuild: ["concepts/overview"] });
    expect(await filesNaming("gamma")).toEqual([]);
    expect(await wiki.removeSource("gamma.md")).toBeNull();
  });

  it("refuses an unsafe id, and says when there is no such source", async () => {
    await expect(wiki.removeSource("../gamma.md")).rejects.toThrow();
    expect(await wiki.removeSource("none.md")).toBeNull();
  });
});

describe("an interrupted removal", () => {
  const steps = {
    "deleting the pages": () => vi.spyOn(pageDelete, "deleteWikiPagesLocked"),
    "writing the index": () => vi.spyOn(indexgen, "generateIndex"),
    "writing the vectors": () => vi.spyOn(embeddingStore, "writeEmbeddingStore"),
    "writing the state": () => vi.spyOn(stateFile, "writeState"),
  };
  it.each(Object.keys(steps) as (keyof typeof steps)[])("before %s is finished by calling it again", async (step) => {
    const spy = steps[step]().mockRejectedValueOnce(new Error("stopped here") as never);
    await expect(wiki.removeSource("gamma.md")).rejects.toThrow("stopped here");
    spy.mockRestore();
    const again = await createWiki({ root }).removeSource("gamma.md");
    expect(again).toEqual({ ...REMOVED, sourceDeleted: step === "writing the vectors" });
    expect(await filesNaming("gamma")).toEqual([]);
    expect(await compile()).toEqual(["compile.generate-page", "compile.generate-seed-page"]);
  });

  it("after the pages went leaves nothing to a compile that skips embeddings", async () => {
    const spy = vi.spyOn(indexgen, "generateIndex").mockRejectedValueOnce(new Error("stopped here"));
    await expect(wiki.removeSource("gamma.md")).rejects.toThrow("stopped here");
    spy.mockRestore();
    process.env.LLMWIKI_PROVIDER = "ollama";
    vi.spyOn(globalThis, "fetch").mockRejectedValue(Object.assign(new Error("no model"), { nonRetryable: true }));
    await expect(wiki.compile({ embeddings: false })).rejects.toThrow("no model");
    await wiki.removeSource("gamma.md");
    expect(await filesNaming("gamma")).toEqual([]);
  });

  it("after the pages went still clears the index of a source that state no longer knew", async () => {
    await wiki.deleteSource("gamma.md");
    await compile();
    const spy = vi.spyOn(indexgen, "generateIndex").mockRejectedValueOnce(new Error("stopped here"));
    await expect(wiki.removeSource("gamma.md")).rejects.toThrow("stopped here");
    spy.mockRestore();
    expect((await wiki.removeSource("gamma.md"))?.pagesRemoved).toEqual(["concepts/gamma"]);
    expect(await filesNaming("gamma")).toEqual([]);
  });

  it("before anything was deleted leaves the project as it was when the vectors cannot be read", async () => {
    await writeFile(path.join(root, ".llmwiki/embeddings.json"), "not json");
    const before = await filesNaming("gamma");
    await expect(wiki.removeSource("gamma.md")).rejects.toThrow("nothing was removed");
    expect(await filesNaming("gamma")).toEqual(before);
  });
});
