/**
 * @file A host-driven compile after a source is removed rewrites the pages it
 * shared from the saved extractions of the remaining sources. Counted at the
 * host's own model callback, because that is where a host pays.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki } from "../../src/index.js";
import { applyRemovalLocked, planRemoval } from "../../src/sources/removal.js";
import { compileCounting, evidenceOf, SOURCE_NAMES } from "./host-models.js";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-operation-reuse-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Remove `gamma.md` the way `llmwiki rm` does. */
async function removeGamma(): Promise<void> {
  const plan = await planRemoval(root, "gamma.md");
  expect((await applyRemovalLocked(root, plan!)).skipped).toEqual([]);
}

describe("a host-driven compile after a removal", () => {
  it.each(["deleting the file", "llmwiki rm"])("writes one page and extracts nothing after %s", async (how) => {
    const wiki = await initWiki({ root });
    for (const title of SOURCE_NAMES) await wiki.ingestText({ title, text: evidenceOf(title) });
    expect(await compileCounting(root)).toHaveLength(7);
    if (how === "llmwiki rm") await removeGamma();
    else await rm(path.join(root, "sources/gamma.md"));
    expect(await compileCounting(root)).toEqual(["compile.generate-page"]);
    expect(await readFile(path.join(root, "wiki/concepts/shared.md"), "utf8")).not.toContain("gamma.md");
  });
});
