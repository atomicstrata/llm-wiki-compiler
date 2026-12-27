/**
 * @file test/batch/rebuild-reuse.test.ts
 * @description After a source is deleted, the batch compile uses the saved
 * extractions of the remaining sources exactly where the classic compile does:
 * all of them, except one that records a contradiction. The dry run of each
 * compile counts the same sources as reusable.
 */

import { unlink } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { dryRunWithoutModel } from "./dry-run-helpers.js";
import { EMBEDDINGS_OFF, compileTwins, compileUnderTestProvider, makeTwin, snapshotOf, sourceNaming, stubDeterministicProvider, TWIN_CASE_TIMEOUT_MS, useTwinFixture, type Twin } from "./helpers.js";

let twin: Twin | undefined;
useTwinFixture(() => twin);

/** Three sources that share one concept; the first contradicts the page `contradicts` names, if any. */
function sharing(contradicts?: string): Record<string, string> {
  const extra = contradicts === undefined ? "" : `Contradicts: ${contradicts}\n`;
  return {
    "alpha.md": sourceNaming("Alpha", "Shared Idea", "Alpha Only") + extra,
    "beta.md": sourceNaming("Beta", "Shared Idea", "Beta Only"),
    "gamma.md": sourceNaming("Gamma", "Shared Idea", "Gamma Only"),
  };
}

/** Delete `gamma.md` from `root`, compile, and return how many saved extractions the dry run promised, which sources were extracted and how many pages were written. */
async function afterDeletion(root: string): Promise<{ reusable: number; extracted: string[]; pages: number }> {
  await unlink(path.join(root, "sources", "gamma.md"));
  const { counts } = await dryRunWithoutModel(root, EMBEDDINGS_OFF);
  const calls = stubDeterministicProvider();
  await compileUnderTestProvider(root, EMBEDDINGS_OFF);
  const extracted = ["Alpha", "Beta", "Gamma"].filter((name) => calls.extractions.some((prompt) => prompt.includes(`${name} discusses things.`)));
  return { reusable: counts.reuseEligible, extracted, pages: calls.pages };
}

describe("saved extractions after a deletion", () => {
  const cases = [
    { contradicts: undefined, extracted: [], pages: 1 },
    { contradicts: "beta-only", extracted: ["Alpha"], pages: 2 },
    { contradicts: "gamma-only", extracted: ["Alpha"], pages: 2 },
  ];
  it.each(cases)("are used the same way by both compiles: %j", async ({ contradicts, extracted, pages }) => {
    twin = await makeTwin(sharing(contradicts));
    await compileTwins(twin, 2);
    const expected = { reusable: 2 - extracted.length, extracted, pages };
    expect(await afterDeletion(twin.plain)).toEqual(expected);
    expect(await afterDeletion(twin.segmented)).toEqual(expected);
    expect(await snapshotOf(twin.segmented)).toEqual(await snapshotOf(twin.plain));
  }, TWIN_CASE_TIMEOUT_MS);
});
