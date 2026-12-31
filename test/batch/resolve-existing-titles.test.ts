/**
 * @file test/batch/resolve-existing-titles.test.ts
 * @description What linking does with the titles a wiki already has, checked on
 * the ordinary resolver and on the batch compile's resolve phase with the same
 * pages, which must come out the same:
 * - a link keeps the page's own wording;
 * - an existing longer title is not split by a link to a new, shorter one;
 * - a changed page links existing titles also when the run adds new pages;
 * - several pages with one title: the first one that can be linked is used;
 * - overlapping titles far apart in a long title list still go longest first.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runResolve } from "../../src/compiler/batch/resolve.js";
import { resolveAndApplyLinks } from "../../src/compiler/resolver.js";
import { TWIN_CASE_TIMEOUT_MS } from "./helpers.js";
import { newScratchBatchRun } from "./scratch-run.js";

/** A wiki before linking: every page as `[slug, title, body]`, and what the run did to them. */
interface Wiki {
  readonly pages: readonly (readonly [slug: string, title: string, body: string])[];
  readonly changed?: readonly string[];
  readonly added?: readonly string[];
}

const owned: string[] = [];

afterEach(async () => {
  await Promise.all(owned.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function projectWith(wiki: Wiki): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "llmwiki-existing-titles-")));
  owned.push(root);
  const concepts = path.join(root, "wiki", "concepts");
  await mkdir(concepts, { recursive: true });
  await Promise.all(wiki.pages.map(([slug, title, body]) =>
    writeFile(path.join(concepts, `${slug}.md`), `---\ntitle: ${title}\nsummary: test\n---\n\n${body}\n`)));
  return root;
}

/** The body of `slug` in `root`. */
async function bodyOf(root: string, slug: string): Promise<string> {
  const page = await readFile(path.join(root, "wiki", "concepts", `${slug}.md`), "utf-8");
  return page.split("---\n\n")[1];
}

/** `slug`'s body after the ordinary resolver linked `wiki`. */
async function linkedByCompile(wiki: Wiki, slug: string): Promise<string> {
  const root = await projectWith(wiki);
  const added = [...(wiki.added ?? [])];
  await resolveAndApplyLinks(root, [...(wiki.changed ?? []), ...added], added);
  return bodyOf(root, slug);
}

/** `slug`'s body after the batch resolve phase linked `wiki`. */
async function linkedByBatch(wiki: Wiki, slug: string): Promise<string> {
  const root = await projectWith(wiki);
  const run = await newScratchBatchRun(root);
  for (const changed of wiki.changed ?? []) await run.put(`gr:${changed}`, { written: true, isNew: false });
  for (const added of wiki.added ?? []) await run.put(`gr:${added}`, { written: true, isNew: true });
  await runResolve(run);
  return bodyOf(root, slug);
}

/** Both ways of linking `wiki` leave `expected`, and the line end after it, as the body of `slug`. */
async function expectLinked(wiki: Wiki, slug: string, expected: string): Promise<void> {
  expect(await linkedByCompile(wiki, slug)).toBe(`${expected}\n`);
  expect(await linkedByBatch(wiki, slug)).toBe(`${expected}\n`);
}

const WORKING_MEMORY = ["working-memory", "Working Memory", "A page."] as const;
const MEMORY = ["memory", "Memory", "A page."] as const;
/** Enough titles to put the two overlapping ones far apart in the list. */
const MANY_TITLES = 511;

describe("linking and the titles a wiki already has", () => {
  it("keeps the page's own wording", async () => {
    const pages = [["note", "Note", "MEMORY, memory and Memory."], MEMORY] as const;
    const expected = "[[memory|MEMORY]], [[memory|memory]] and [[memory|Memory]].";
    await expectLinked({ pages, changed: ["note"] }, "note", expected);
    await expectLinked({ pages, added: ["memory"] }, "note", expected);
  });

  it("does not split an existing title that shares only a separator with a new one", async () => {
    const pages = [["note", "Note", "AI / Models."], ["models", "\"/ Models\"", "A page."], ["ai", "AI /", "A page."]] as const;
    await expectLinked({ pages, added: ["ai"] }, "note", "AI / Models.");
  });

  it("links the words beside a longer link, the same for a changed page and for new titles", async () => {
    const pages = [
      ["note", "Note", "Models of working memory consolidation."], ["models", "Models of Working Memory", "A page."],
      ["memory-consolidation", "Memory Consolidation", "A page."], ["consolidation", "Consolidation", "A page."],
    ] as const;
    const expected = "[[models|Models of working memory]] [[consolidation|consolidation]].";
    await expectLinked({ pages, changed: ["note"] }, "note", expected);
    await expectLinked({ pages, added: ["models", "consolidation"] }, "note", expected);
  });

  it("finds an existing title that starts inside a cut-off mention of itself", async () => {
    const pages = [["note", "Note", "xAPI // API // API // x."], ["long", "API // API /", "A page."], ["short", "\"/ API // x\"", "A page."]] as const;
    await expectLinked({ pages, added: ["short"] }, "note", "xAPI // API // API // x.");
  });

  it.each([
    { label: "contains", title: "Memory", text: "Working Memory is not memory.", expected: "Working Memory is not [[added|memory]]." },
    { label: "follows a cut-off mention of", title: "Working", text: "xWorking Working Memory.", expected: "xWorking Working Memory." },
    { label: "overlaps", title: "Memory Model", text: "A Working Memory Model, a Memory Model.", expected: "A Working Memory Model, a [[added|Memory Model]]." },
  ])("does not split an existing title that $label a new one", async ({ title, text, expected }) => {
    const pages = [["note", "Note", text], WORKING_MEMORY, ["added", title, "A page."]] as const;
    await expectLinked({ pages, added: ["added"] }, "note", expected);
  });

  it("links existing titles on a changed page when the run also adds a page", async () => {
    const pages = [["note", "Note", "Working Memory, memory and Attention."], WORKING_MEMORY, MEMORY, ["attention", "Attention", "A page."]] as const;
    await expectLinked({ pages, changed: ["note"], added: ["attention"] }, "note",
      "[[working-memory|Working Memory]], [[memory|memory]] and [[attention|Attention]].");
  });

  it("uses the first page that can be linked when several have one title", async () => {
    const pages = [["note", "Note", "On memory."], ["a[[b", "Memory", "A page."], MEMORY, ["memory2", "Memory", "A page."]] as const;
    await expectLinked({ pages, changed: ["note"] }, "note", "On [[memory|memory]].");
  });

  it("tries each page of one title at each place", async () => {
    const pages = [["note", "Note", "Memory(/u) and Memory.\n\n[beta|Memory]: /ref"], ["alpha", "Memory", "A page."], ["beta", "Memory", "A page."]] as const;
    const expected = "[[beta|Memory]](/u) and [[alpha|Memory]].\n\n[beta|Memory]: /ref";
    await expectLinked({ pages, changed: ["note"] }, "note", expected);
    await expectLinked({ pages, added: ["alpha", "beta"] }, "note", expected);
  });

  it("keeps the listing's order for overlapping titles of one length", async () => {
    const pages = [["note", "Note", "Alpha Beta Gamma."], ["a", "Beta Gamma", "A page."], ["b", "Alpha Beta", "A page."]] as const;
    const expected = "Alpha [[a|Beta Gamma]].";
    await expectLinked({ pages, changed: ["note"] }, "note", expected);
    await expectLinked({ pages, added: ["a", "b"] }, "note", expected);
  });

  it("puts the longest title first across a long title list", async () => {
    const others = Array.from({ length: MANY_TITLES }, (_, i) => [`n${String(i).padStart(3, "0")}`, `Unrelated ${i}`, "A page."] as const);
    const pages = [["a-note", "Note", "Working Memory and memory."], MEMORY, ...others, WORKING_MEMORY] as const;
    await expectLinked({ pages, changed: ["a-note"] }, "a-note", "[[working-memory|Working Memory]] and [[memory|memory]].");
  }, TWIN_CASE_TIMEOUT_MS);
});
