/**
 * @file What `wiki.removeSource` does with pages and proposals the compile
 * state does not name as the source's own: it removes those made only from the
 * source, and names, but leaves alone, what may hold a person's work.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Wiki } from "../../src/index.js";
import { writeCandidate } from "../../src/compiler/candidates.js";
import { listCandidates } from "../../src/compiler/candidate-read.js";
import { ingestSource } from "../../src/commands/ingest.js";
import { PENDING_EMBEDDINGS_FILE, QUARANTINED_EMBEDDINGS_FILE } from "../../src/utils/constants.js";
import { loadPendingEmbeddings, writePendingEmbeddings } from "../../src/utils/pending-embeddings.js";
import * as pageDelete from "../../src/wiki/delete-page.js";
import { writePage } from "../fixtures/write-page.js";
import { compileCounting, compiledProject, fileExists } from "./host-models.js";

let root: string;
let wiki: Wiki;
beforeEach(async () => {
  ({ root, wiki } = await compiledProject("remove-reach"));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });


describe("what removeSource finds beyond the compile state", () => {
  it("removes orphaned pages that list the source, and keeps other orphaned pages", async () => {
    const concepts = path.join(root, "wiki/concepts");
    await writePage(concepts, "old-gamma", { title: "Old", summary: "s", orphaned: true, sources: ["gamma.md"] }, "Old text.");
    await writePage(concepts, "old-both", { title: "Both", summary: "s", orphaned: true, sources: ["gamma.md", "beta.md"] }, "Old text.");
    await writePage(concepts, "old-beta", { title: "Beta", summary: "s", orphaned: true, sources: ["beta.md"] }, "Old text.");
    const result = await wiki.removeSource("gamma.md");
    expect(result?.pagesRemoved.sort()).toEqual(["concepts/gamma", "concepts/old-both", "concepts/old-gamma"]);
    expect(result?.stillNaming.pages).toEqual([]);
    expect(await fileExists(root, "wiki/concepts/old-beta.md")).toBe(true);
  });

  it("removes a page that still lists the source after its ownership moved on, and marks it before it goes", async () => {
    await writePage(path.join(root, "wiki/concepts"), "beta", { title: "Beta", summary: "s", sources: ["gamma.md", "beta.md"] }, "Gamma text.");
    const interrupted = vi.spyOn(pageDelete, "deleteWikiPagesLocked").mockImplementationOnce(async () => {
      await rm(path.join(root, "wiki/concepts/beta.md"));
      throw new Error("stopped here");
    });
    await expect(wiki.removeSource("gamma.md")).rejects.toThrow("stopped here");
    interrupted.mockRestore();
    await wiki.removeSource("gamma.md");
    await compileCounting(root);
    expect(await readFile(path.join(root, "wiki/concepts/beta.md"), "utf8")).not.toContain("Gamma text.");
  });

  it("names, and keeps, saved answers that name the source or a page that goes", async () => {
    await mkdir(path.join(root, "wiki/queries"), { recursive: true });
    const queries = path.join(root, "wiki/queries");
    await writePage(queries, "cites", { title: "Cites", summary: "s" }, "An answer. ^[gamma.md:1-1]");
    await writePage(queries, "links", { title: "Links", summary: "s" }, "See [[Shared]].");
    await writePage(queries, "links-by-id", { title: "By id", summary: "s" }, "See [[concepts/gamma]].");
    await writePage(queries, "contradicts", { title: "Contradicts", summary: "s", contradictedBy: [{ slug: "gamma" }] }, "Text.");
    await writePage(queries, "other", { title: "Other", summary: "s" }, "See [[Alpha]]. ^[alpha.md:1-1]");
    const result = await wiki.removeSource("gamma.md");
    expect(result?.stillNaming.pages.sort()).toEqual(["queries/cites", "queries/contradicts", "queries/links", "queries/links-by-id"]);
    expect(await fileExists(root, "wiki/queries/cites.md")).toBe(true);
  });

  it("removes a pending proposal made only from the source, and names one that other sources share", async () => {
    const draft = { summary: "s", body: "---\ntitle: P\nsummary: s\n---\n\nText.\n" };
    const only = await writeCandidate(root, { ...draft, title: "Only", slug: "only", sources: ["gamma.md"] });
    const both = await writeCandidate(root, { ...draft, title: "Both", slug: "both", sources: ["gamma.md", "beta.md"] });
    const other = await writeCandidate(root, { ...draft, title: "Other", slug: "other", sources: ["beta.md"] });
    const result = await wiki.removeSource("gamma.md");
    expect(result).toMatchObject({ proposalsRemoved: [only.id], stillNaming: { proposals: [both.id] } });
    expect((await listCandidates(root)).map(({ id }) => id).sort()).toEqual([both.id, other.id].sort());
  });

  it("takes removed pages out of the lists of pages waiting to be embedded", async () => {
    const waiting = ["concepts/alpha", "concepts/gamma", "concepts/shared"].map((pageId) => ({ pageId, attempts: 1 }));
    for (const file of [PENDING_EMBEDDINGS_FILE, QUARANTINED_EMBEDDINGS_FILE] as const) await writePendingEmbeddings(root, waiting, file);
    await wiki.removeSource("gamma.md");
    for (const file of [PENDING_EMBEDDINGS_FILE, QUARANTINED_EMBEDDINGS_FILE] as const) {
      expect((await loadPendingEmbeddings(root, file)).map(({ pageId }) => pageId)).toEqual(["concepts/alpha"]);
    }
  });

  it("removes the original files kept for the source", async () => {
    const file = path.join(root, "survey.txt");
    await writeFile(file, "A survey of the north pier. ".repeat(5));
    const { filename } = await ingestSource(root, file, [], { keepOriginal: true });
    expect(await fileExists(root, `originals/${filename}`)).toBe(true);
    expect((await wiki.removeSource(filename))?.pagesRemoved).toEqual([]);
    expect(await fileExists(root, `originals/${filename}`)).toBe(false);
  });

  it("removes the original files of a source that went before its first compile, and nothing a person put beside them", async () => {
    const file = path.join(root, "survey.txt");
    await writeFile(file, "A survey of the north pier. ".repeat(5));
    const { filename } = await ingestSource(root, file, [], { keepOriginal: true });
    const folder = path.join(root, "originals", filename);
    await writeFile(path.join(folder, "mine.txt"), "Mine.");
    await rm(path.join(root, "sources", filename));
    expect(await wiki.removeSource(filename)).toMatchObject({ id: filename, sourceDeleted: false, pagesRemoved: [], pagesToRebuild: [] });
    expect(await readdir(folder)).toEqual(["mine.txt"]);
    expect(await wiki.removeSource(filename)).toBeNull();
  });
});
