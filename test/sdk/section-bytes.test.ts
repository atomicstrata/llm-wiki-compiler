/**
 * @file `sectionBytes` through the SDK: a long source is read whole, one
 * request per section, and each page is written from the sections that name
 * its concept, under the source's own line numbers.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, runCompilerOperation, SDK_FEATURES, type CompilerChatCall, type PromptLimitError, type Wiki } from "../../src/index.js";
import { parseFrontmatter } from "../../src/utils/markdown.js";
import { fileExists, hostModels } from "./host-models.js";

const SECTION = 2_000;
const TIME = "2026-01-31T09:30:00.000Z";
type Options = { rebuildSources?: string[]; sectionBytes?: number; maxPromptBytes?: number; concurrency?: number };
/** What the fake model answers for a section, unless it is left to `topicsIn`. */
type Answer = (text: string) => string | undefined;

let root: string;
let wiki: Wiki;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-section-bytes-"));
  wiki = await initWiki({ root });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** A chapter of about 1,500 bytes that names `topics`. */
const chapter = (title: string, ...topics: string[]): string =>
  `## ${title}\n${topics.map((topic) => `<${topic}> is described in ${title}.`).join("\n")}\n${`Filler of ${title}.\n`.repeat(70)}`;
const book = (...chapters: string[]): string => chapters.join("\n");
const add = (title: string, text: string) => wiki.ingestText({ title, text, source: title, ingestedAt: TIME });

const documentOf = ({ system }: CompilerChatCall): string => system.split("--- SOURCE DOCUMENT ---").pop()!;
/** The answer of a model that finds every `<Topic>` in the text and decides on every earlier slug. */
function topicsIn(request: CompilerChatCall): string {
  const topics = [...new Set([...documentOf(request).matchAll(/<(\w+)>/g)].map((match) => match[1]!))];
  const previous = JSON.parse(/Previous slugs \(data\): (.*)/.exec(request.system)?.[1] ?? "[]") as string[];
  return JSON.stringify({
    concepts: topics.map((concept) => ({ concept, summary: `About ${concept}.`, is_new: true })),
    withdrawn_slugs: previous.filter((slug) => !topics.some((topic) => topic.toLowerCase() === slug)),
  });
}

/** Compile, and return the requests that read a source, those that wrote a page, and how it ended. */
async function compile(options: Options, answer: Answer = () => undefined) {
  const requests: CompilerChatCall[] = [];
  const complete = async (request: CompilerChatCall): Promise<string> => {
    requests.push(request);
    if (request.purpose !== "compile.extract-concepts") return "A page.";
    return answer(documentOf(request)) ?? topicsIn(request);
  };
  const run = runCompilerOperation({ kind: "compile", root, compiledAt: TIME, ...options, models: { ...hostModels([]), complete } });
  const error = await run.then(() => undefined, (reason: unknown) => reason);
  const reads = requests.filter(({ purpose }) => purpose === "compile.extract-concepts");
  return { reads, error, page: (name: string) => requests.find(({ messages }) => messages[0]!.content.includes(`page for "${name}"`))?.system };
}

/** The line numbers a page's request shows, with the source's text. */
const shownLines = (system: string): string[] => system.match(/^ *\d+ \| .*$/gm)!;

describe("a source longer than sectionBytes", () => {
  it("is read in full, one request per section, and each page gets only its sections", async () => {
    await add("book", book(chapter("One", "Alpha"), chapter("Two", "Beta"), chapter("Three", "Gamma"), chapter("Four", "Delta")));
    const { reads, page, error } = await compile({ sectionBytes: SECTION });
    expect(error).toBeUndefined();
    const saved = await readFile(path.join(root, "sources/book.md"), "utf-8");
    expect(reads.map((request) => documentOf(request).slice(3)).join("")).toBe(saved);
    expect(reads).toHaveLength(4);
    const lines = saved.split("\n");
    for (const line of shownLines(page("Delta")!)) {
      const [, number, text] = /^ *(\d+) \| (.*)$/.exec(line)!;
      expect(lines[Number(number) - 1]).toBe(text!);
    }
    expect(page("Delta")).toContain("<Delta> is described in Four.");
    expect(page("Delta")).not.toContain("Filler of One.");
  });

  it("gets one page for a topic of two sections, from both, with a mark between them", async () => {
    await add("book", book(chapter("One", "Alpha"), chapter("Two", "Beta"), chapter("Three", "Alpha")));
    const { reads, page } = await compile({ sectionBytes: SECTION });
    expect(reads.map(({ system }) => /Earlier concepts \(data\): (.*)/.exec(system)?.[1])).toEqual([undefined, '["Alpha"]', '["Alpha","Beta"]']);
    expect(page("Alpha")).toMatch(/Filler of One\.[^]*\n\[…lines not shown…\]\n[^]*Filler of Three\./);
    expect(page("Alpha")).not.toContain("Filler of Two.");
  });

  it("may have sections without a concept, but not a whole source without one", async () => {
    await add("book", book(chapter("One", "Alpha"), chapter("Two")));
    expect((await compile({ sectionBytes: SECTION })).error).toBeUndefined();
    await add("empty", book(chapter("One"), chapter("Two")));
    expect((await compile({ sectionBytes: SECTION })).error).toMatchObject({ code: "compile_incomplete" });
  });

  it.each([
    ["is not JSON", "nonsense"],
    ["names no title", JSON.stringify({ concepts: [{ concept: " ", summary: "Text.", is_new: true }] })],
    ["has no summary", JSON.stringify({ concepts: [{ concept: "Beta", summary: " ", is_new: true }] })],
    ["has a tag that is not text", JSON.stringify({ concepts: [{ concept: "Beta", summary: "Text.", is_new: true, tags: [1] }] })],
  ])("teaches nothing and is read again when one section's answer twice %s", async (_name, bad) => {
    await add("book", book(chapter("One", "Alpha"), chapter("Two", "Beta"), chapter("Three", "Gamma")));
    const failed = await compile({ sectionBytes: SECTION }, (text) => text.includes("<Beta>") ? bad : undefined);
    expect(failed.reads).toHaveLength(3);
    expect(failed.reads[2]).toEqual(failed.reads[1]!);
    expect(failed.error).toMatchObject({ code: "compile_incomplete" });
    expect(await fileExists(root, "wiki/concepts/alpha.md")).toBe(false);
    expect((await compile({ sectionBytes: SECTION })).reads).toHaveLength(3);
    expect(await fileExists(root, "wiki/concepts/gamma.md")).toBe(true);
  });
});

it("asks once more for a section whose first answer was cut off", async () => {
  await add("book", book(chapter("One", "Alpha"), chapter("Two", "Beta"), chapter("Three", "Gamma")));
  let cutOff = '{"concepts": [{"concept": "Be';
  const { reads, error } = await compile({ sectionBytes: SECTION }, (text) => {
    if (!text.includes("<Beta>")) return undefined;
    const answer = cutOff;
    cutOff = "";
    return answer || undefined;
  });
  expect(error).toBeUndefined();
  expect(reads).toHaveLength(4);
  expect(await fileExists(root, "wiki/concepts/beta.md")).toBe(true);
});

describe("a source read in sections before", () => {
  /** A compiled book of three sections about Alpha, Beta and Gamma, then changed so that all are read again. */
  async function changedBook(): Promise<void> {
    const chapters = [chapter("One", "Alpha"), chapter("Two", "Beta"), chapter("Three", "Gamma")];
    await add("book", book(...chapters));
    await compile({ sectionBytes: SECTION });
    await add("book", `${book(...chapters)}\nOne more line.`);
  }
  const previousIn = ({ system }: CompilerChatCall): unknown => JSON.parse(/Previous slugs \(data\): (.*)/.exec(system)?.[1] ?? "[]");

  it("is not asked again about a page that an earlier section kept", async () => {
    await changedBook();
    const { reads } = await compile({ sectionBytes: SECTION });
    expect(reads.map(previousIn)).toEqual([["alpha", "beta", "gamma"], ["beta", "gamma"], ["gamma"]]);
  });

  it("keeps a page that one section left out and another one has", async () => {
    await changedBook();
    const { error } = await compile({ sectionBytes: SECTION }, (text) =>
      text.includes("<Alpha>") ? JSON.stringify({ concepts: [{ concept: "Alpha", summary: "Text.", is_new: false }] }) : undefined);
    expect(error).toBeUndefined();
    expect((await wiki.status()).orphanedPages).toEqual([]);
  });

  it("keeps a page that one section both keeps and withdraws", async () => {
    await changedBook();
    const both = JSON.stringify({ concepts: [{ concept: "Alpha", summary: "Text.", is_new: false }], withdrawn_slugs: ["alpha", "beta", "gamma"] });
    const { error } = await compile({ sectionBytes: SECTION }, (text) => text.includes("<Alpha>") ? both : undefined);
    expect(error).toBeUndefined();
    expect((await wiki.status()).orphanedPages).toEqual([]);
  });

  it("withdraws no page that no section has, unless every section says so", async () => {
    await changedBook();
    const silent = JSON.stringify({ concepts: [], withdrawn_slugs: ["alpha", "beta"] });
    const { error } = await compile({ sectionBytes: SECTION }, (text) => text.includes("<Gamma>") ? silent : undefined);
    expect(error).toMatchObject({ code: "compile_incomplete" });
    expect((await wiki.status()).orphanedPages).toEqual([]);
  });

  it("keeps a topic that moved to another section and loses one that no section has", async () => {
    await add("book", book(chapter("One", "Alpha"), chapter("Two", "Beta")));
    await compile({ sectionBytes: SECTION });
    await add("book", book(chapter("One"), chapter("Two", "Alpha"), chapter("Three", "Gamma")));
    expect((await compile({ sectionBytes: SECTION })).error).toBeUndefined();
    expect((await wiki.status()).orphanedPages).toEqual(["beta"]);
  });

  it("is not read again when another source shares its page, whatever the option is then", async () => {
    await add("book", book(chapter("One", "Alpha"), chapter("Two", "Beta"), chapter("Three", "Gamma")));
    await compile({ sectionBytes: SECTION });
    await add("note", "<Gamma> has a note of its own. ".repeat(4));
    const { reads, page, error } = await compile({});
    expect(error).toBeUndefined();
    expect(reads).toHaveLength(1);
    expect(page("Gamma")).toContain("<Gamma> is described in Three.");
    expect(page("Gamma")).toContain("has a note of its own");
    expect(page("Gamma")).not.toContain("Filler of One.");
  });
});

it("reads a source again when the saved position of a topic is not in its text", async () => {
  await add("book", book(chapter("One", "Alpha"), chapter("Two", "Beta")));
  await compile({ sectionBytes: SECTION });
  const statePath = path.join(root, ".llmwiki/state.json");
  const state = await readFile(statePath, "utf-8");
  expect(state).toMatch(/"end":\s*\d+/);
  await writeFile(statePath, state.replace(/("end":\s*)\d+/, "$1999999"));
  await add("note", "<Beta> has a note of its own. ".repeat(4));
  expect((await compile({ sectionBytes: SECTION })).reads).toHaveLength(3);
});

describe("what sections of one source say about the same topic", () => {
  /** A section's answer about Alpha alone. */
  const alpha = (provenance_state: string, confidence: number, ...tags: string[]): string =>
    JSON.stringify({ concepts: [{ concept: "Alpha", summary: "About Alpha.", is_new: true, provenance_state, confidence, tags }], withdrawn_slugs: [] });
  const compileParts = (...answers: string[]) =>
    compile({ sectionBytes: SECTION }, (text) => answers.find((_, index) => text.includes(`## Part${index}`)));
  const pageOf = async () => parseFrontmatter(await readFile(path.join(root, "wiki/concepts/alpha.md"), "utf-8")).meta;

  it("keeps every tag and the more careful origin, and is merged only with another source", async () => {
    await add("book", book(chapter("Part0", "Alpha"), chapter("Part1", "Alpha")));
    const expected = { provenanceState: "ambiguous", confidence: 0.5, tags: ["finance", "history", "risk"] };
    expect((await compileParts(alpha("ambiguous", 0.9, "finance", "history"), alpha("extracted", 0.5, "history", "risk"))).error).toBeUndefined();
    const state = JSON.parse(await readFile(path.join(root, ".llmwiki/state.json"), "utf-8"));
    expect(state.sources["book.md"].extraction.concepts).toEqual([expect.objectContaining(expected)]);
    expect(await pageOf()).toMatchObject(expected);

    await add("note", "<Alpha> has a note of its own. ".repeat(4));
    expect((await compile({ sectionBytes: SECTION })).error).toBeUndefined();
    expect(await pageOf()).toMatchObject({ provenanceState: "merged", confidence: 0.5 });
  });

  it.each([
    ["extracted", "inferred", "inferred"],
    ["inferred", "ambiguous", "ambiguous"],
    ["extracted", "extracted", "extracted"],
    ["not stated", "extracted", "extracted"],
    ["not stated", "not stated", undefined],
  ])("%s and %s give the origin %s, in either order", async (first, second, expected) => {
    for (const [one, two] of [[first, second], [second, first]]) {
      await add("book", book(chapter("Part0", "Alpha"), chapter("Part1", "Alpha"), `Written ${one} first.`));
      expect((await compileParts(alpha(one, 1), alpha(two, 1))).error).toBeUndefined();
      expect((await pageOf()).provenanceState).toBe(expected);
    }
  });
});

describe("sectionBytes and other settings", () => {
  const CHAPTERS = ["One", "Two", "Three", "Four", "Five"].map((title) => chapter(title, title));

  it("lets a source be read that is too long for the prompt limit", async () => {
    await add("book", book(...CHAPTERS));
    const refused = (await compile({ maxPromptBytes: 6_500 })).error as PromptLimitError;
    expect(refused.code).toBe("prompt_limit_exceeded");
    const { reads, error } = await compile({ maxPromptBytes: 6_500, sectionBytes: SECTION });
    expect(error).toBeUndefined();
    expect(reads).toHaveLength(5);
  });

  it("refuses before the first request when a section cannot fit the prompt limit", async () => {
    await add("book", book(...CHAPTERS));
    const { reads, error } = await compile({ maxPromptBytes: 3_000, sectionBytes: SECTION });
    expect(reads).toHaveLength(0);
    expect((error as PromptLimitError).prompts.map(({ name }) => name)).toEqual(["book.md"]);
  });

  it("asks for a limited number of concepts, so that an answer is not cut off", async () => {
    await add("book", book(...CHAPTERS));
    const { reads } = await compile({ sectionBytes: SECTION });
    for (const { system } of reads) expect(system).toContain("at most 8 new ones");
  });

  it("changes no request for a source that is not longer", async () => {
    await add("note", chapter("One", "Alpha"));
    const { reads } = await compile({ sectionBytes: 50_000 });
    expect(reads[0]!.system).toContain("identify 3-8 distinct");
    expect(reads[0]!.system).not.toContain("part 1");
  });

  it.each([999, 1_000.5, Number.NaN, "2000"])("is refused before any effect when it is %p", async (sectionBytes) => {
    await add("note", chapter("One", "Alpha"));
    await expect(wiki.compile({ sectionBytes: sectionBytes as number })).rejects.toThrow("sectionBytes must be a whole number of at least 1000");
    expect((await compile({ sectionBytes: sectionBytes as number })).reads).toEqual([]);
  });

  it("plans in a dry run exactly the requests the compile then sends", async () => {
    await add("long", book(chapter("One", "Alpha"), chapter("Two", "Beta"), chapter("Three", "Gamma")));
    await add("longer", book(chapter("One", "Delta"), chapter("Two", "Eta"), chapter("Three", "Zeta"), chapter("Four", "Iota")));
    await add("note", "A short note about <Kappa>.");
    const { sections, estimates } = await wiki.compileDryRun({ sectionBytes: SECTION });
    const sent = (await compile({ sectionBytes: SECTION })).reads;
    const sentFor = (word: string): number => sent.filter((request) => documentOf(request).includes(word)).length;
    expect(sections).toMatchObject({ requests: sent.length, reuseEligibleRequests: 0, sources: { total: 2, truncated: false } });
    expect(sections!.sources.items.map(({ requests }) => requests)).toEqual([4, 3]);
    expect(sentFor("Kappa")).toBe(1);
    expect(estimates.basis.join(" ")).toContain("sections.requests assumes");
    expect((await wiki.compileDryRun()).sections).toBeUndefined();
  });

  it("counts apart what a saved extraction may save", async () => {
    const shared = await add("long", book(chapter("One", "Alpha"), chapter("Two", "Beta"), chapter("Three", "Gamma")));
    const note = await add("note", "A short note about <Alpha>.");
    await compile({ sectionBytes: SECTION });
    const plan = await wiki.compileDryRun({ sectionBytes: SECTION, rebuildSources: [note.filename] });
    expect(plan.sections).toEqual({
      requests: 4, reuseEligibleRequests: 3, sources: { total: 1, truncated: false, items: [{ file: shared.filename, requests: 3, reuseEligible: true }] },
    });
    expect((await compile({ sectionBytes: SECTION, rebuildSources: [note.filename] })).reads).toHaveLength(1);
  });

  it("is refused with a ceiling per source, also by a dry run, and is named for hosts", async () => {
    await expect(wiki.compile({ sectionBytes: SECTION, maxConceptsPerSource: 5 })).rejects.toThrow("cannot be combined");
    await expect(wiki.compileDryRun({ sectionBytes: SECTION, maxConceptsPerSource: 5 })).rejects.toThrow("cannot be combined");
    await expect(wiki.compileDryRun({ sectionBytes: 999 })).rejects.toThrow("at least 1000");
    expect(SDK_FEATURES.sectionBytes).toBe(true);
  });
});
