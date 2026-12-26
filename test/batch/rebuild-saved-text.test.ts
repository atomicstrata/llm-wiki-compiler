/**
 * @file test/batch/rebuild-saved-text.test.ts
 * @description What a remaining source's saved extraction says may have been
 * learned from the removed source, because extraction sees the wiki index. So
 * after a removal none of that text may stay on a page of a source that shared
 * one with the removed source, in the index, in the project state or in a later
 * prompt, in the classic and the batch compile alike.
 */

import { readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { generateAnswer } from "../../src/commands/query.js";
import { BatchRun } from "../../src/compiler/batch/run-store.js";
import { listCandidates } from "../../src/compiler/candidates.js";
import { parseFrontmatter } from "../../src/utils/markdown.js";
import * as planner from "../../src/trust/planner.js";
import { readState, writeState } from "../../src/utils/state.js";
import { DeterministicProvider, withProvider } from "../helpers/deterministic-provider.js";
import { EMBEDDINGS_OFF, compileUnderTestProvider, makeTwin, sourceNaming, stubDeterministicProvider, TWIN_CASE_TIMEOUT_MS, useTwinFixture, type Twin } from "./helpers.js";

/** A claim only `alpha.md` makes. */
const SENTINEL = "zebra-tariff";
let twin: Twin | undefined;
useTwinFixture(() => twin);

/** Beta's extraction answer, whose text repeats Alpha's claim and also holds a tag of Beta's own. */
function answerRepeatingAlpha(system: string): string | undefined {
  if (!system.split("--- SOURCE DOCUMENT ---").pop()!.includes("Beta discusses things.")) return undefined;
  return JSON.stringify({ withdrawn_slugs: [], concepts: ["Shared Idea", "Beta Only"].map((concept) => ({
    concept, summary: `${concept} explains it.\nThe ${SENTINEL} is high.\n- **[Tariff](tariff.md)** — The ${SENTINEL} is high.`, is_new: true, confidence: 0.7, tags: [SENTINEL, "beta-only"],
  })) });
}

/** Compile `root`, with Beta repeating Alpha's claim when `repeating`; returns the extraction prompts. */
async function compile(root: string, repeating = false): Promise<string[]> {
  const { extractions } = stubDeterministicProvider(undefined, repeating ? answerRepeatingAlpha : undefined);
  await compileUnderTestProvider(root, EMBEDDINGS_OFF);
  return extractions;
}

const page = (root: string, slug: string) => readFile(path.join(root, `wiki/concepts/${slug}.md`), "utf8");
const shared = (root: string) => page(root, "shared-idea");

/** The wiki files, and the compile state as it reads now, that hold Alpha's claim. */
async function placesWithClaim(root: string): Promise<string[]> {
  const entries = await readdir(path.join(root, "wiki"), { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  const texts = await Promise.all([...files.map((file) => readFile(file, "utf8")), readState(root).then((state) => JSON.stringify(state))]);
  return [...files.map((file) => path.relative(root, file).split(path.sep).join("/")), "state"].filter((_, at) => texts[at]!.includes(SENTINEL));
}

/** Everything a question that selects Beta's own page sends to the model. */
async function questionPrompts(root: string): Promise<string> {
  const sent: string[] = [];
  const provider = new DeterministicProvider({
    extract: (system) => { sent.push(system); return JSON.stringify({ pages: ["concepts/beta-only"], reasoning: "It fits." }); },
    page: (system, messages) => { sent.push(system, JSON.stringify(messages)); return "An answer."; },
  });
  await withProvider(provider, () => generateAnswer(root, "What is beta only?"));
  return sent.join("\n");
}
const indexLine = async (root: string) => (await readFile(path.join(root, "wiki/index.md"), "utf8")).split("\n").find((line) => line.includes("[[shared-idea|"));

/** Interrupt the next compile after it wrote its pages and before it recorded that; returns once it failed. */
async function interruptAfterPages(root: string, kind: "plain" | "segmented"): Promise<void> {
  if (kind === "plain") {
    const before = await readState(root);
    await compile(root);
    return writeState(root, before);
  }
  const checkpoint = BatchRun.prototype.checkpoint;
  const failing = vi.spyOn(BatchRun.prototype, "checkpoint").mockImplementation(async function (this: BatchRun, patch) {
    if (this.meta.phase === "generate" && patch?.phase === undefined) throw new Error("injected failure after the pages");
    return checkpoint.call(this, patch);
  });
  await expect(compile(root)).rejects.toThrow("injected failure after the pages");
  failing.mockRestore();
}

/** Ways in which the new metadata of Beta's own page does not get written; each returns how to end it. */
const REFUSALS = {
  "it lost its title": async (root: string) => {
    await writeFile(path.join(root, "wiki/concepts/beta-only.md"), (await page(root, "beta-only")).replace(/^title: .*\n/m, ""));
    return () => {};
  },
  "the write was refused": async () => {
    const plan = planner.planPageMutation;
    const spy = vi.spyOn(planner, "planPageMutation").mockImplementation(async (input) => {
      const result = await plan(input);
      return input.target.slug === "beta-only" ? { ...result, decision: "deny", planned: [] } : result;
    });
    return () => spy.mockRestore();
  },
};
/** The pages that wait for a later compile. */
const waiting = async (root: string) => (await readState(root)).frozenSlugs;

describe.each(["plain", "segmented"] as const)("after a removal, the %s compile", (kind) => {
  /** Alpha is compiled first, then Beta, whose saved extraction repeats Alpha's claim; then Alpha goes. */
  async function removeAlpha(others: Readonly<Record<string, string>> = {}): Promise<string> {
    twin = await makeTwin({ "alpha.md": sourceNaming("Alpha", "Shared Idea", "Alpha Only") });
    const root = twin[kind];
    await compile(root);
    await writeFile(path.join(root, "sources/beta.md"), sourceNaming("Beta", "Shared Idea", "Beta Only"));
    for (const [name, text] of Object.entries(others)) await writeFile(path.join(root, "sources", name), text);
    await compile(root, true);
    await unlink(path.join(root, "sources/alpha.md"));
    return root;
  }

  it("keeps the saved text out of the rebuilt page and the index", async () => {
    const root = await removeAlpha();
    expect(await compile(root)).toEqual([]);
    expect(await shared(root)).not.toContain(SENTINEL);
    const { meta, body } = parseFrontmatter(await shared(root));
    expect(meta).toMatchObject({ sources: ["beta.md"], confidence: 0.7, tags: ["beta-only"] });
    expect(body).toContain(meta.summary as string);
    expect(await indexLine(root)).toBe(`- **[[shared-idea|Shared Idea]]** — ${meta.summary as string}`);
  }, TWIN_CASE_TIMEOUT_MS);

  it("takes the saved text off the source's other pages, without a model call for them", async () => {
    const root = await removeAlpha();
    const before = await page(root, "beta-only");
    const calls = stubDeterministicProvider();
    const { pages } = await compileUnderTestProvider(root, EMBEDDINGS_OFF);
    expect({ extractions: calls.extractions, generated: calls.pages }).toEqual({ extractions: [], generated: 1 });
    if (kind === "plain") expect([...pages].sort()).toEqual(["beta-only", "shared-idea"]);
    const [old, now] = [before, await page(root, "beta-only")].map(parseFrontmatter);
    expect(now.body).toBe(old.body);
    expect(now.meta).toEqual({ ...old.meta, summary: old.body.trim().split("\n")[0], tags: ["beta-only"], updatedAt: now.meta.updatedAt });
    expect(await placesWithClaim(root)).toEqual([]);
    const prompts = await questionPrompts(root);
    expect(prompts).toContain(old.body.trim().split("\n")[0]!);
    expect(prompts).not.toContain(SENTINEL);
  }, TWIN_CASE_TIMEOUT_MS);

  it("still reports the source's other pages when a compile is run again after an interruption", async () => {
    const root = await removeAlpha();
    await interruptAfterPages(root, kind);
    expect(await page(root, "beta-only")).not.toContain(SENTINEL);
    await writeFile(path.join(root, "log.md"), "");
    await compile(root);
    const log = await readFile(path.join(root, "log.md"), "utf8");
    for (const slug of ["shared-idea", "beta-only"]) expect(log).toContain(`[[${slug}]]`);
  }, TWIN_CASE_TIMEOUT_MS);

  it("leaves those pages alone at the next removal", async () => {
    const root = await removeAlpha({ "delta.md": sourceNaming("Delta", "Shared Idea") });
    await compile(root);
    const { mtimeMs } = await stat(path.join(root, "wiki/concepts/beta-only.md"));
    const before = await page(root, "beta-only");
    await unlink(path.join(root, "sources/delta.md"));
    await compile(root);
    expect(parseFrontmatter(await shared(root)).meta.sources).toEqual(["beta.md"]);
    expect(await page(root, "beta-only")).toBe(before);
    expect((await stat(path.join(root, "wiki/concepts/beta-only.md"))).mtimeMs).toBe(mtimeMs);
  }, TWIN_CASE_TIMEOUT_MS);

  it.each(Object.keys(REFUSALS) as (keyof typeof REFUSALS)[])("tries one of those pages again when %s", async (refusal) => {
    const root = await removeAlpha();
    const end = await REFUSALS[refusal](root);
    await compile(root);
    end();
    expect(await placesWithClaim(root)).toContain("wiki/concepts/beta-only.md");
    expect(await shared(root)).not.toContain(SENTINEL);
    expect(await waiting(root)).toEqual(["beta-only"]);
    expect(await compile(root)).toEqual([]);
    expect(await placesWithClaim(root)).toEqual([]);
    expect(await waiting(root)).toEqual([]);
  }, TWIN_CASE_TIMEOUT_MS);

  it("does not wait for one of those pages that is gone", async () => {
    const root = await removeAlpha();
    await unlink(path.join(root, "wiki/concepts/beta-only.md"));
    await compile(root);
    expect(await waiting(root)).toEqual([]);
  }, TWIN_CASE_TIMEOUT_MS);

  it("keeps a tag that any of the page's sources supports", async () => {
    const root = await removeAlpha({ "delta.md": sourceNaming("Delta", "Beta Only") });
    const file = path.join(root, "wiki/concepts/beta-only.md");
    await writeFile(file, (await page(root, "beta-only")).replace(/^tags:$/m, "tags:\n  - beta"));
    await compile(root);
    expect(parseFrontmatter(await page(root, "beta-only")).meta).toMatchObject({ sources: ["beta.md", "delta.md"], tags: ["beta", "beta-only"] });
  }, TWIN_CASE_TIMEOUT_MS);

  // A batch compile refuses to run under a review policy.
  it.skipIf(kind === "segmented")("holds a page with new metadata when a review policy holds pages", async () => {
    const root = await removeAlpha();
    const before = await page(root, "beta-only");
    await writeFile(path.join(root, ".llmwiki/config.json"), JSON.stringify({ version: 1, review: { hold: ["all"] } }));
    await compile(root);
    expect(await page(root, "beta-only")).toBe(before);
    const held = (await listCandidates(root)).find(({ slug }) => slug === "beta-only")!;
    expect(parseFrontmatter(held.body).body).toBe(parseFrontmatter(before).body);
    expect(held.sources).toEqual(["beta.md"]);
    expect(JSON.stringify(held)).not.toContain(SENTINEL);
    expect((await readState(root)).sources["beta.md"]!.concepts).toEqual(["shared-idea", "beta-only"]);
    // A held page is not live, so the live one still waits.
    expect(await waiting(root)).toEqual(["shared-idea", "beta-only"]);
    await unlink(path.join(root, ".llmwiki/config.json"));
    await compile(root);
    expect(await placesWithClaim(root)).toEqual([]);
    expect(await waiting(root)).toEqual([]);
  }, TWIN_CASE_TIMEOUT_MS);

  it("writes a page again from its sources when another of them is extracted afresh", async () => {
    const root = await removeAlpha({ "delta.md": `${sourceNaming("Delta", "Shared Idea", "Beta Only")}Contradicts: shared-idea\n` });
    const calls = stubDeterministicProvider();
    await compileUnderTestProvider(root, EMBEDDINGS_OFF);
    expect(calls.extractions).toHaveLength(1);
    expect(parseFrontmatter(await page(root, "beta-only")).meta).toMatchObject({ sources: ["beta.md", "delta.md"], summary: "Beta Only summary." });
    expect(await placesWithClaim(root)).toEqual([]);
  }, TWIN_CASE_TIMEOUT_MS);

  it("does not bring the saved text back in a later compile", async () => {
    const root = await removeAlpha();
    await compile(root);
    const gamma = path.join(root, "sources/gamma.md");
    await writeFile(gamma, sourceNaming("Gamma", "Shared Idea", "Gamma Only"));
    expect(await compile(root)).toHaveLength(1);
    await writeFile(gamma, `${sourceNaming("Gamma", "Gamma Only")}Withdrawn: shared-idea\n`);
    expect(await compile(root)).toHaveLength(1);
    expect(parseFrontmatter(await shared(root)).meta.sources).toEqual(["beta.md"]);
    expect(await shared(root)).not.toContain(SENTINEL);
  }, TWIN_CASE_TIMEOUT_MS);

  it("shows a fresh extraction the titles of existing pages, not their summaries", async () => {
    const root = await removeAlpha();
    await writeFile(path.join(root, "sources/gamma.md"), sourceNaming("Gamma", "Shared Idea", "Gamma Only"));
    const [prompt, ...more] = await compile(root);
    expect(more).toEqual([]);
    expect(prompt).toContain("- **[[beta-only|Beta Only]]**");
    expect(prompt).not.toContain(SENTINEL);
  }, TWIN_CASE_TIMEOUT_MS);

  it("leaves an empty summary empty when nothing was removed", async () => {
    twin = await makeTwin({ "alpha.md": sourceNaming("Alpha", "Shared Idea") });
    stubDeterministicProvider(undefined, () => JSON.stringify({ concepts: [{ concept: "Shared Idea", summary: "", is_new: true }] }));
    await compileUnderTestProvider(twin[kind], EMBEDDINGS_OFF);
    expect(parseFrontmatter(await shared(twin[kind])).meta.summary).toBe("");
  }, TWIN_CASE_TIMEOUT_MS);
});
