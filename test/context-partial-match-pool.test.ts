/**
 * The `llmwiki context` partial-match fallback only sees pages that may enter
 * a context pack. A page type a profile opts out with
 * `retrieval.includeInContext: false` must not come back through the looser
 * match, even when it answers the question better than every eligible page.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildContextPack } from "../src/context/build.js";
import { writeMarkdownPage, writeProfileFile } from "./fixtures/profile-fixtures.js";

const QUESTION = "How does spectral routing reduce training latency?";
const BEST_MATCH = "ideas/full-answer";
const ELIGIBLE_MATCH = "experiments/part-answer";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "context-partial-pool-"));
  await writeMarkdownPage(root, "wiki/ideas", "full-answer", "---\n---\nSpectral routing can reduce training latency.");
  await writeMarkdownPage(root, "wiki/experiments", "part-answer", "---\n---\nSpectral routing changed training cost.");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Ask the question in a project whose `ideas` pages are, or are not, allowed in context. */
async function packWithIdeas(includeInContext: boolean) {
  await writeProfileFile(root, {
    schemaVersion: 1,
    profileId: "test-partial-pool",
    entities: {
      ideas: { directory: "wiki/ideas", retrieval: { includeInContext } },
      experiments: { directory: "wiki/experiments" },
    },
  } as never);
  const pack = await buildContextPack({ root, prompt: QUESTION });
  return { ids: pack.primary.map((page) => String(page.id)), codes: pack.warnings.map((warning) => warning.code) };
}

describe("partial matches respect the context pool", () => {
  it("ranks the fuller page first while its type is allowed in context", async () => {
    const { ids, codes } = await packWithIdeas(true);
    expect(codes).toContain("partial-match");
    expect(ids).toEqual([BEST_MATCH, ELIGIBLE_MATCH]);
  });

  it("returns only the eligible partial match once that type is excluded", async () => {
    const { ids, codes } = await packWithIdeas(false);
    expect(codes).toContain("partial-match");
    expect(ids).toEqual([ELIGIBLE_MATCH]);
  });
});
