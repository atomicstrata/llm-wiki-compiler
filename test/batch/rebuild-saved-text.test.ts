/**
 * @file test/batch/rebuild-saved-text.test.ts
 * @description What a remaining source's saved extraction says may have been
 * learned from the removed source, because extraction sees the wiki index. So
 * after a removal none of that text may reach a rebuilt page, the index, the
 * project state or a later prompt, in the classic and the batch compile alike.
 */

import { readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { parseFrontmatter } from "../../src/utils/markdown.js";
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

const shared = (root: string) => readFile(path.join(root, "wiki/concepts/shared-idea.md"), "utf8");
const indexLine = async (root: string) => (await readFile(path.join(root, "wiki/index.md"), "utf8")).split("\n").find((line) => line.includes("[[shared-idea|"));

describe.each(["plain", "segmented"] as const)("after a removal, the %s compile", (kind) => {
  /** Alpha is compiled first, then Beta, whose saved extraction repeats Alpha's claim; then Alpha goes. */
  async function removeAlpha(): Promise<string> {
    twin = await makeTwin({ "alpha.md": sourceNaming("Alpha", "Shared Idea", "Alpha Only") });
    const root = twin[kind];
    await compile(root);
    await writeFile(path.join(root, "sources/beta.md"), sourceNaming("Beta", "Shared Idea", "Beta Only"));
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
