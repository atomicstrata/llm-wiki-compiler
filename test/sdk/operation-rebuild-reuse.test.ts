/**
 * @file A host-driven compile after a source is removed rewrites the pages it
 * shared from the saved extractions of the remaining sources. Counted at the
 * host's own model callback, because that is where a host pays.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, runCompilerOperation, type CompilerOperationModels } from "../../src/index.js";
import { applyRemovalLocked, planRemoval } from "../../src/sources/removal.js";

const NAMES = ["Alpha", "Beta", "Gamma"];
let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-operation-reuse-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Host models that give every source one shared concept and one of its own, and record each chat purpose. */
function countingModels(purposes: string[]): CompilerOperationModels {
  return {
    chat: { provider: "host", model: "writer" },
    embedding: { provider: "host", model: "vectors", dimensions: 2, fingerprint: "a".repeat(64) },
    embeddingBatchSize: 4,
    complete: async (request) => {
      purposes.push(request.purpose);
      if (request.purpose !== "compile.extract-concepts") return "A page about the fixture sources.";
      const source = JSON.stringify(request).split("--- SOURCE DOCUMENT ---").pop()!;
      const own = NAMES.find((name) => source.includes(`${name} evidence`))!;
      return JSON.stringify({ withdrawn_slugs: [], concepts: ["Shared", own].map((concept) => ({ concept, summary: "A fixture.", is_new: true })) });
    },
    embed: async ({ inputs }) => inputs.map(() => [1, 0]),
  };
}

/** Compile the project and return the purposes of its chat calls. */
async function compile(): Promise<string[]> {
  const purposes: string[] = [];
  await runCompilerOperation({ kind: "compile", root, models: countingModels(purposes) });
  return purposes;
}

/** Remove `gamma.md` the way `llmwiki rm` does. */
async function removeGamma(): Promise<void> {
  const plan = await planRemoval(root, "gamma.md");
  expect((await applyRemovalLocked(root, plan!)).skipped).toEqual([]);
}

describe("a host-driven compile after a removal", () => {
  it.each(["deleting the file", "llmwiki rm"])("writes one page and extracts nothing after %s", async (how) => {
    const wiki = await initWiki({ root });
    for (const title of NAMES) await wiki.ingestText({ title, text: `${title} evidence about the shared subject. `.repeat(4) });
    expect(await compile()).toHaveLength(7);
    if (how === "llmwiki rm") await removeGamma();
    else await rm(path.join(root, "sources/gamma.md"));
    expect(await compile()).toEqual(["compile.generate-page"]);
    expect(await readFile(path.join(root, "wiki/concepts/shared.md"), "utf8")).not.toContain("gamma.md");
  });
});
