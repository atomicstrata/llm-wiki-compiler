/**
 * @file `wiki.removeSource` where a name alone misleads: page names that differ
 * only by case, owners only a held proposal names, a seed page written over a
 * source's own, and an id that names nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Wiki } from "../../src/index.js";
import type { SeedPage } from "../../src/schema/index.js";
import { pagesReached, unaccountedPages, type ReachPage } from "../../src/sources/removal-reach.js";
import { writeCandidate } from "../../src/compiler/candidates.js";
import { readState, writeState } from "../../src/utils/state.js";
import type { WikiState } from "../../src/utils/types.js";
import { writePage } from "../fixtures/write-page.js";
import { compileCounting, compiledProject, evidenceOf, fileExists } from "./host-models.js";

const page = (slug: string, meta: string): ReachPage => ({ id: `concepts/${slug}`, content: `---\ntitle: T\nsummary: s\n${meta}\n---\n\nText.\n` });
const seed: SeedPage = { title: "Overview", kind: "overview", summary: "s", relatedSlugs: ["gamma"] };
const owns = (concepts: string[], attests: string[] = []) => ({
  hash: "h", compiledAt: "", concepts, authored: Object.fromEntries(attests.map((slug) => [slug, { hash: "h", attestedAt: "" }])),
});
const state = (sources: object): WikiState => ({ version: 1, indexHash: "", sources }) as WikiState;

const nothing = { seeds: [], candidates: [], sources: [] };

describe("page names that differ only by case", () => {
  it("keeps the handwritten page a seed page's name would open on some disks", () => {
    const reached = pagesReached("gamma.md", { ...nothing, pages: [page("Overview", "kind: concept")], seeds: [seed], state: state({ "gamma.md": owns(["gamma"]) }) });
    expect(reached).toMatchObject({ removed: ["gamma"], seeds: [] });
  });

  it("removes a compiled page although a person attested another one of that name", () => {
    const pages = [page("shared", "promptVersion: v1\nsources: [gamma.md]"), page("Shared", "sources: [beta.md]")];
    const reached = pagesReached("gamma.md", { ...nothing, pages, state: state({ "gamma.md": owns(["shared"]), "beta.md": owns([], ["Shared"]) }) });
    expect(reached.removed).toEqual(["shared"]);
  });
});

it("names a seed page the schema dropped although a source owns a page of that name", () => {
  const pages = [page("overview", "promptVersion: v1\nsources: []")];
  expect(unaccountedPages(pages, [], new Set())).toEqual(["concepts/overview"]);
  expect(unaccountedPages(pages, [], new Set(["overview"]))).toEqual([]);
});

describe("in a compiled project", () => {
  let root: string;
  let wiki: Wiki;
  beforeEach(async () => { ({ root, wiki } = await compiledProject("remove-names")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  /** Make the shared page one that only Gamma supports, and return the state. */
  async function onlyGammaShares(): Promise<WikiState> {
    const page = path.join(root, "wiki/concepts/shared.md");
    await writeFile(page, (await readFile(page, "utf8")).replace("  - alpha.md\n  - beta.md\n", ""));
    const before = await readState(root);
    for (const id of ["alpha.md", "beta.md"]) before.sources[id] = { ...before.sources[id]!, concepts: [id.replace(".md", "")] };
    await writeState(root, before);
    return before;
  }

  /** Remove Gamma, and expect the shared page to be announced for the next compile and written by it. */
  async function expectSharedPageBack(): Promise<void> {
    expect((await wiki.removeSource("gamma.md"))?.pagesToRebuild).toContain("concepts/shared");
    await compileCounting(root);
    expect(await fileExists(root, "wiki/concepts/shared.md")).toBe(true);
  }

  it("has the next compile write a page whose other source is compiled only in pending proposals", async () => {
    const before = await onlyGammaShares();
    const sourceStates = { "beta.md": { ...before.sources["beta.md"]!, concepts: ["shared", "beta"] } };
    delete before.sources["beta.md"];
    await writeState(root, before);
    const draft = { summary: "s", body: "---\ntitle: P\nsummary: s\n---\n\nText.\n", sourceStates };
    await writeCandidate(root, { ...draft, title: "Shared", slug: "shared", sources: ["beta.md", "gamma.md"] });
    await writeCandidate(root, { ...draft, title: "Beta", slug: "beta", sources: ["beta.md"] });
    await expectSharedPageBack();
  });

  it("has the next compile write a page whose other source only a held proposal names", async () => {
    await onlyGammaShares();
    const config = path.join(root, ".llmwiki/config.json");
    await writeFile(config, JSON.stringify({ version: 1, review: { hold: ["all"] } }));
    for (const name of ["Beta", "Gamma"]) await appendFile(path.join(root, `sources/${name.toLowerCase()}.md`), `\n${evidenceOf(name)}`);
    await expect(compileCounting(root)).rejects.toThrow("compile_incomplete");
    await rm(config);
    await expectSharedPageBack();
  });

  it("leaves the index alone for an id that names nothing", async () => {
    await mkdir(path.join(root, "wiki/queries"), { recursive: true });
    await writePage(path.join(root, "wiki/queries"), "what-is-gamma", { title: "What are [[Gamma]] and [[Input/Output]]?", summary: "s" }, "Text.");
    await compileCounting(root);
    const index = await readFile(path.join(root, "wiki/index.md"), "utf8");
    await writeFile(path.join(root, "wiki/index.md"), `${index}\nkept`);
    expect(await wiki.removeSource("missing.md")).toBeNull();
    expect(await readFile(path.join(root, "wiki/index.md"), "utf8")).toBe(`${index}\nkept`);
  });
});
