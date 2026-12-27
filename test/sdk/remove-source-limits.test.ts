/**
 * @file Where `wiki.removeSource` must stop or go further than ownership says:
 * pages a person attested, seed pages written from seed pages, pages an
 * interrupted compile left unowned, proposals that would hold up a rebuild,
 * damaged records, another spelling of the name, and a second vector file.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Wiki } from "../../src/index.js";
import { sha256Text } from "../../src/connectors/hash.js";
import { listCandidates } from "../../src/compiler/candidate-read.js";
import { writeCandidate } from "../../src/compiler/candidates.js";
import { readState, writeState } from "../../src/utils/state.js";
import { writePage } from "../fixtures/write-page.js";
import { compileCounting, compiledProject, fileExists } from "./host-models.js";

let root: string;
let wiki: Wiki;
const compile = () => compileCounting(root);
const text = (file: string) => readFile(path.join(root, file), "utf8");
const seeds = (...pages: [title: string, from: string][]) => writeFile(path.join(root, ".llmwiki/schema.json"), JSON.stringify({
  version: 1, seedPages: pages.map(([title, from]) => ({ title, kind: "overview", summary: "s", relatedSlugs: [from] })),
}));

beforeEach(async () => {
  ({ root, wiki } = await compiledProject("remove-limits"));
});
afterEach(async () => { delete process.env.LLMWIKI_BINARY_EMBEDDINGS; await rm(root, { recursive: true, force: true }); });

describe("which pages removeSource takes", () => {
  it("never takes a page a person attested, even one named like a seed page", async () => {
    await writePage(path.join(root, "wiki/concepts"), "overview", { title: "Overview", summary: "s", sources: ["beta.md"] }, "Written by hand.");
    const [page, source] = [await text("wiki/concepts/overview.md"), await text("sources/beta.md")];
    await wiki.attestPageSources({ page: "overview", pageHash: sha256Text(page), sources: [{ file: "beta.md", hash: sha256Text(source) }] });
    await seeds(["Overview", "gamma"]);
    await wiki.removeSource("gamma.md");
    expect(await text("wiki/concepts/overview.md")).toBe(page);
  });

  it("takes a seed page the schema has since tied to other pages", async () => {
    await seeds(["Overview", "gamma"]);
    await compileCounting(root);
    await seeds(["Overview", "alpha"]);
    expect((await wiki.removeSource("gamma.md"))?.pagesToRebuild.sort()).toEqual(["concepts/overview", "concepts/shared"]);
    expect(await fileExists(root, "wiki/concepts/overview.md")).toBe(false);
  });

  it("keeps another source's proposal for a page that is not there yet, though a seed page has its name", async () => {
    await seeds(["Delta", "alpha"]);
    const proposal = await writeCandidate(root, { title: "Delta", slug: "delta", summary: "s", body: "---\ntitle: Delta\nsummary: s\n---\n\nText.\n", sources: ["beta.md"] });
    expect(await wiki.removeSource("gamma.md")).toMatchObject({ proposalsRemoved: [], stillNaming: { proposals: [] } });
    expect((await listCandidates(root)).map(({ id }) => id)).toEqual([proposal.id]);
  });

  it("lists a page of the source as one to write again when it is a seed page too", async () => {
    await seeds(["Gamma", "alpha"]);
    expect(await wiki.removeSource("gamma.md")).toMatchObject({ pagesRemoved: [], pagesToRebuild: ["concepts/shared", "concepts/gamma"] });
    await compileCounting(root);
    expect(await fileExists(root, "wiki/concepts/gamma.md")).toBe(true);
  });

  it("keeps the seed pages when the source has no pages yet", async () => {
    await seeds(["Overview", "gamma"]);
    await compileCounting(root);
    await wiki.ingestText({ title: "Delta", text: "Delta evidence. ".repeat(9) });
    expect(await wiki.removeSource("delta.md")).toMatchObject({ sourceDeleted: true, pagesToRebuild: [] });
    expect(await fileExists(root, "wiki/concepts/overview.md")).toBe(true);
  });

  it("takes seed pages written from seed pages", async () => {
    await seeds(["Digest", "overview"], ["Overview", "gamma"]);
    await compile();
    expect((await wiki.removeSource("gamma.md"))?.pagesToRebuild.sort()).toEqual(["concepts/digest", "concepts/overview", "concepts/shared"]);
    expect(await fileExists(root, "wiki/concepts/digest.md")).toBe(false);
  });

  it("takes a compiled page whose first compile never recorded an owner", async () => {
    const state = await readState(root);
    delete state.sources["gamma.md"];
    await writeState(root, state);
    expect((await wiki.removeSource("gamma.md"))?.pagesRemoved).toEqual(["concepts/gamma"]);
    expect(await fileExists(root, "wiki/concepts/gamma.md")).toBe(false);
  });

  it("treats another spelling of the name as no such source", async () => {
    expect(await wiki.removeSource("GAMMA.md")).toBeNull();
    expect(await fileExists(root, "sources/gamma.md")).toBe(true);
  });
});

describe("which proposals removeSource takes", () => {
  const body = "---\ntitle: P\nsummary: s\n---\n\nText.\n";

  it("takes a compiled proposal for a page that goes, so the next compile can write that page", async () => {
    const hash = sha256Text(await text("wiki/concepts/shared.md"));
    const proposal = await writeCandidate(root, { title: "Shared", slug: "shared", summary: "s", body, sources: ["alpha.md", "beta.md", "gamma.md"], expectedTargetHash: hash });
    expect((await wiki.removeSource("gamma.md"))?.proposalsRemoved).toEqual([proposal.id]);
    await compile();
    expect(await fileExists(root, "wiki/concepts/shared.md")).toBe(true);
  });

  it("leaves both of two records that claim one id", async () => {
    const [only, both] = [await writeCandidate(root, { title: "Only", slug: "only", summary: "s", body, sources: ["gamma.md"] }),
      await writeCandidate(root, { title: "Both", slug: "both", summary: "s", body, sources: ["beta.md", "gamma.md"] })];
    await writeFile(path.join(root, ".llmwiki/candidates", `${only.id}.json`), JSON.stringify({ ...only, id: both.id }));
    const result = await wiki.removeSource("gamma.md");
    result?.stillNaming.proposals.sort();
    expect(result).toMatchObject({ proposalsRemoved: [], stillNaming: { proposals: [both.id, only.id].sort() } });
    expect(await listCandidates(root)).toHaveLength(2);
  });
});

it.each([
  ["no file", undefined],
  ["a file that is no proposal", "not json"],
])("keeps a proposal whose id names %s, and names it by its own file", async (_label, other) => {
  const only = await writeCandidate(root, { title: "Only", slug: "only", summary: "s", body: "Text.", sources: ["gamma.md"] });
  const folder = path.join(root, ".llmwiki/candidates");
  await writeFile(path.join(folder, `${only.id}.json`), JSON.stringify({ ...only, id: "elsewhere-1a2b3c4d" }));
  if (other !== undefined) await writeFile(path.join(folder, "elsewhere-1a2b3c4d.json"), other);
  const before = await readdir(folder);
  expect(await wiki.removeSource("gamma.md")).toMatchObject({ proposalsRemoved: [], stillNaming: { proposals: [only.id] } });
  expect(await readdir(folder)).toEqual(before);
});

describe("what removeSource checks and cleans on disk", () => {
  it.each([
    ["the record of kept originals", "originals/gamma.md/.llmwiki-kept.json"],
    ["the profile", ".llmwiki/profile.json"],
  ])("refuses before any change when %s is damaged", async (_label, file) => {
    await writeCandidate(root, { title: "Only", slug: "only", summary: "s", body: "Text.", sources: ["gamma.md"] });
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), "not json");
    const state = await text(".llmwiki/state.json");
    await expect(wiki.removeSource("gamma.md")).rejects.toThrow();
    expect(await text(".llmwiki/state.json")).toBe(state);
    expect([await fileExists(root, "sources/gamma.md"), await fileExists(root, "wiki/concepts/gamma.md"), (await listCandidates(root)).length]).toEqual([true, true, 1]);
  });

  it("leaves no older vector file behind when vectors are saved in the binary format", async () => {
    process.env.LLMWIKI_BINARY_EMBEDDINGS = "1";
    await wiki.removeSource("gamma.md");
    expect((await readdir(path.join(root, ".llmwiki"))).filter((name) => name.startsWith("embeddings"))).toEqual(["embeddings.bin"]);
  });
});
