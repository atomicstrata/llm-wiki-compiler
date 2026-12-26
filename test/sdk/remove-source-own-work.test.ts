/**
 * @file `wiki.removeSource` and what a person wrote or decided: a page or draft
 * of theirs is never taken, a page held for review is still written again, and
 * whatever cannot be read or removed stops the call before anything changes.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { appendFile, chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Wiki } from "../../src/index.js";
import { listCandidates } from "../../src/compiler/candidate-read.js";
import { writeCandidate } from "../../src/compiler/candidates.js";
import { sha256Text } from "../../src/connectors/hash.js";
import { JOURNAL_PRESTATE_MAX_BYTES } from "../../src/utils/constants.js";
import { removeSourceFrom, readState, writeState } from "../../src/utils/state.js";
import { writePage } from "../fixtures/write-page.js";
import { compileCounting, compiledProject, evidenceOf, fileExists, SOURCE_NAMES } from "./host-models.js";

let root: string;
let wiki: Wiki;
const text = (file: string) => readFile(path.join(root, file), "utf8");
const schema = (value: object) => writeFile(path.join(root, ".llmwiki/schema.json"), JSON.stringify({ version: 1, ...value }));
const overview = { seedPages: [{ title: "Overview", kind: "overview", summary: "s", relatedSlugs: ["gamma"] }] };
const draft = { title: "P", summary: "s", body: "---\ntitle: P\nsummary: s\n---\n\nText.\n" };

beforeEach(async () => {
  ({ root, wiki } = await compiledProject("remove-own"));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("a person's own pages and drafts", () => {
  it("keeps a handwritten page that only shares its name with a declared seed page", async () => {
    await writePage(path.join(root, "wiki/concepts"), "overview", { title: "Overview", summary: "s" }, "Written by hand.");
    await schema(overview);
    expect((await wiki.removeSource("gamma.md"))?.pagesToRebuild).toEqual(["concepts/shared"]);
    expect(await text("wiki/concepts/overview.md")).toContain("Written by hand.");
  });

  it("names a generated seed page the schema no longer declares", async () => {
    await schema(overview);
    await compileCounting(root);
    await schema({});
    const page = path.join(root, "wiki/concepts/overview.md");
    await writeFile(page, (await readFile(page, "utf8")).replaceAll(/\[\[|\]\]/g, ""));
    expect((await wiki.removeSource("gamma.md"))?.stillNaming.pages).toEqual(["concepts/overview"]);
  });

  it("names a proposed answer that only links to a page that goes", async () => {
    const answer = await writeCandidate(root, { ...draft, slug: "tell-me-more", body: draft.body.replace("Text.", "See [[Gamma]]."), sources: [], targetDirectory: "queries" });
    expect((await wiki.removeSource("gamma.md"))?.stillNaming.proposals).toEqual([answer.id]);
  });

  it("keeps and names an imported draft for a page that goes", async () => {
    const imported = await writeCandidate(root, { ...draft, slug: "shared", sources: ["beta.md"], reviewMode: "imported", expectedTargetHash: sha256Text(await text("wiki/concepts/shared.md")) });
    expect((await wiki.removeSource("gamma.md"))?.stillNaming.proposals).toEqual([imported.id]);
    // The next compile puts the page it writes in the draft's place, and holds it for review.
    await expect(compileCounting(root)).rejects.toThrow("compile_incomplete");
    expect((await listCandidates(root)).map(({ slug, reviewMode, sources }) => ({ slug, reviewMode, sources }))).toEqual([{ slug: "shared", reviewMode: "policy", sources: ["alpha.md", "beta.md"] }]);
    expect(await fileExists(root, "wiki/concepts/shared.md")).toBe(false);
  });

  it.each(["gamma", "never-written"])("keeps and names an imported draft for %s that lists only the source", async (slug) => {
    const imported = await writeCandidate(root, { ...draft, slug, sources: ["gamma.md"], reviewMode: "imported" });
    expect(await wiki.removeSource("gamma.md")).toMatchObject({ proposalsRemoved: [], stillNaming: { proposals: [imported.id] } });
    expect((await listCandidates(root)).map(({ id }) => id)).toEqual([imported.id]);
  });
});

it("has the next compile write a shared page whose owners a review hold cleared", async () => {
  const config = path.join(root, ".llmwiki/config.json");
  await writeFile(config, JSON.stringify({ version: 1, review: { hold: ["all"] } }));
  for (const name of SOURCE_NAMES) await appendFile(path.join(root, `sources/${name.toLowerCase()}.md`), `\n${evidenceOf(name)}`);
  await expect(compileCounting(root)).rejects.toThrow("compile_incomplete");
  await rm(config);
  expect((await readState(root)).sources["alpha.md"]?.concepts).toEqual([]);
  expect((await wiki.removeSource("gamma.md"))?.pagesToRebuild).toEqual(["concepts/shared"]);
  await compileCounting(root);
  expect(await text("wiki/concepts/shared.md")).toMatch(/sources:\n {2}- alpha\.md\n {2}- beta\.md\n[a-z]/);
});

describe("removeSource refuses before any change", () => {
  const refusesUnchanged = async () => {
    const state = await text(".llmwiki/state.json");
    await expect(wiki.removeSource("gamma.md")).rejects.toThrow();
    expect([await text(".llmwiki/state.json"), await fileExists(root, "sources/gamma.md"), await fileExists(root, "wiki/concepts/gamma.md")]).toEqual([state, true, true]);
  };

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("when a pending proposal cannot be read", async () => {
    const { id } = await writeCandidate(root, { ...draft, slug: "only", sources: ["gamma.md"] });
    await chmod(path.join(root, ".llmwiki/candidates", `${id}.json`), 0);
    await refusesUnchanged();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0).each(["concepts", "research/papers"])("when the pages in wiki/%s cannot be listed", async (name) => {
    const folder = path.join(root, "wiki", name);
    await mkdir(folder, { recursive: true });
    const state = await text(".llmwiki/state.json");
    await chmod(folder, 0);
    await expect(wiki.removeSource("gamma.md")).rejects.toThrow();
    await chmod(folder, 0o755);
    expect([await text(".llmwiki/state.json"), await fileExists(root, "sources/gamma.md")]).toEqual([state, true]);
  });

  it("when a page is too large to be removed safely", async () => {
    await appendFile(path.join(root, "wiki/concepts/gamma.md"), "x".repeat(JOURNAL_PRESTATE_MAX_BYTES));
    await refusesUnchanged();
  });
});

it("rewrites an index left behind when nothing else of the source is left", async () => {
  await rm(path.join(root, "sources/gamma.md"));
  await rm(path.join(root, "wiki/concepts/gamma.md"));
  await writePage(path.join(root, "wiki/concepts"), "shared", { title: "Shared", summary: "s", sources: ["alpha.md"] }, "Alpha.");
  await writeState(root, removeSourceFrom(await readState(root), "gamma.md"));
  // Other pages of the same name must not hide that the index lists a page that is gone.
  for (const folder of ["queries", "research/papers"]) {
    await mkdir(path.join(root, "wiki", folder), { recursive: true });
    await writePage(path.join(root, "wiki", folder), "gamma", { title: "Gamma", summary: "s" }, "Text.");
  }
  const index = await text("wiki/index.md");
  await writeFile(path.join(root, "wiki/index.md"), `${index}\n- **[[gamma|Gamma]]** — s\n`);
  expect(await text("wiki/index.md")).toContain("[[gamma|Gamma]]");
  expect(await wiki.removeSource("gamma.md")).toBeNull();
  expect((await text("wiki/index.md")).split("[[gamma|Gamma]]")).toHaveLength(2);
});

it("takes the source's name only as stored, also in another Unicode form", async () => {
  const [stored, other] = ["caf\u00e9.md", "cafe\u0301.md"];
  await writeFile(path.join(root, "sources", stored), `---\ntitle: C\n---\n\n${evidenceOf("Alpha")}`);
  expect(await wiki.removeSource(other)).toBeNull();
  expect(await fileExists(root, `sources/${stored}`)).toBe(true);
});

it("removes a source of a project that has no wiki folder yet", async () => {
  await rm(path.join(root, "wiki"), { recursive: true });
  await rm(path.join(root, ".llmwiki/state.json"));
  expect(await wiki.removeSource("gamma.md")).toMatchObject({ sourceDeleted: true, pagesRemoved: [] });
});
