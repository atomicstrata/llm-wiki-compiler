/**
 * @file A compile that waits for its answers ends with the same files, result
 * and requests as one that is never interrupted, whatever the order and the
 * portions its answers arrive in.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, type Wiki } from "../../src/index.js";
import { forgetExtractions, inOneGo, inSteps, sourceAbout, type Arrival, type Options } from "./step-fixture.js";

const EXTRACT = ["extract-concepts"], PAGES = ["generate-page"], SEEDS = ["generate-seed-page"], VECTORS = ["embed-documents"];
let folder: string, input: string, wiki: Wiki;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-step-"));
  input = path.join(folder, "input");
  wiki = await initWiki({ root: input });
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

const ingest = async (texts: Record<string, string>): Promise<void> => {
  for (const [title, text] of Object.entries(texts)) await wiki.ingestText({ title, text, ingestedAt: "2026-01-30T08:00:00.000Z" });
};

/** Give the project two seed pages; the second builds on the first pages. */
async function addSeedPages(): Promise<void> {
  const seedPages = [
    { title: "Overview", kind: "overview", summary: "All of it.", relatedSlugs: ["shared"] },
    { title: "Second look", kind: "overview", summary: "Again.", relatedSlugs: ["alpha"] },
  ];
  await mkdir(path.join(input, ".llmwiki"), { recursive: true });
  await writeFile(path.join(input, ".llmwiki", "schema.json"), JSON.stringify({ version: 1, defaultKind: "concept", kinds: {}, seedPages }));
}

/** Replace the input by the project one uninterrupted compile makes of it. */
async function compileInput(): Promise<void> {
  const { files } = await inOneGo(input);
  await rm(input, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(input, file)), { recursive: true });
    await writeFile(path.join(input, file), Buffer.from(text, "latin1"));
  }
  wiki = await initWiki({ root: input });
}

/** Both ways end the same; returns what each wait was for. */
async function expectSame(options: Options = {}, arrival?: Arrival): Promise<string[][]> {
  const whole = await inOneGo(input, options);
  const { waits, ...steps } = await inSteps(input, options, arrival);
  expect(steps).toEqual(whole);
  return waits;
}

const THREE = { Alpha: sourceAbout("Shared", "Alpha"), Beta: sourceAbout("Shared", "Beta"), Gamma: sourceAbout("Gamma") };

describe("a compile in steps", () => {
  it("asks for all sources, then all pages, all seed pages and all vectors, more than run at once", async () => {
    await ingest(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Text ${i}`, sourceAbout("Shared", `Subject ${i}`)])));
    await ingest({ Twin: sourceAbout("Shared", "Subject 3") });
    await addSeedPages();
    expect(await expectSame({ concurrency: 3 })).toEqual([EXTRACT, PAGES, SEEDS, VECTORS]);
  });

  it.each<{ label: string; arrival: Arrival }>([
    { label: "last first, one at a time", arrival: (open) => open.slice(-1) },
    { label: "every other one", arrival: (open) => open.filter((_, i) => i % 2 === 0) },
    { label: "all, in reverse", arrival: (open) => [...open].reverse() },
  ])("ends the same when answers arrive $label", async ({ arrival }) => {
    await ingest(THREE);
    await addSeedPages();
    await expectSame({}, arrival);
  });

  it("waits again for unchanged sources that share a new subject", async () => {
    await ingest(THREE);
    await compileInput();
    await forgetExtractions(input);
    await ingest({ Delta: sourceAbout("Gamma", "Delta") });
    expect(await expectSame()).toEqual([EXTRACT, EXTRACT, PAGES, VECTORS]);
  });

  it("ends the same after a source was removed, and in the binary form", async () => {
    await ingest(THREE);
    await compileInput();
    await rm(path.join(input, "sources", "alpha.md"));
    await expectSame({ binaryEmbeddings: true });
  });

  it("waits for seed pages when no source changed", async () => {
    await ingest(THREE);
    await compileInput();
    await addSeedPages();
    expect(await expectSame()).toEqual([SEEDS, VECTORS]);
  });

  it("asks for nothing when there is nothing to do", async () => {
    await ingest(THREE);
    await compileInput();
    expect(await expectSame()).toEqual([]);
  });

});
