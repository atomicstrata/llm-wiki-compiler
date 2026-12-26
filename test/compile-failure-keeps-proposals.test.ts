/**
 * A live compile replaces a pending proposal with the page it writes. The
 * proposal may go only once that page IS written: a compile that fails while
 * other pages are still being generated writes nothing, so it must not have
 * deleted a proposal along the way.
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { listCandidates } from "../src/compiler/candidates.js";
import { compileAndReport } from "../src/compiler/index.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { useReconciliationProject } from "./fixtures/reconciliation-project.js";
import { conceptPage } from "./fixtures/review-target-approve.js";
import { fatal } from "./helpers/gated-provider.js";

const ctx = useReconciliationProject({ dirSuffix: "failure-keeps-proposals", sourceContent: "# Topic\n\nTopic evidence." });
const source = (name: string) => path.join(ctx.dir, "sources", name);
const slugs = async () => (await listCandidates(ctx.dir)).map((candidate) => candidate.slug).sort();

/** One concept per source; the page call for "Topic" runs `topicPage`. "alpha" generates first at concurrency 1. */
function mockProvider(topicPage: () => string): void {
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(async (system) => {
    const concept = system.includes("Alpha evidence") ? "Alpha" : "Topic";
    return JSON.stringify({ concepts: [{ concept, summary: `${concept}.`, is_new: true, confidence: 0.9 }] });
  });
  vi.spyOn(AnthropicProvider.prototype, "complete").mockImplementation(async (system) =>
    system.includes("Alpha evidence") ? "Alpha body.\n" : topicPage());
}

/** A pending proposal for each of two pages, then a change to both sources for a plain compile to pick up. */
beforeEach(async () => {
  await writeFile(source("alpha.md"), "# Alpha\n\nAlpha evidence.");
  mockProvider(() => "Topic body.\n");
  await compileAndReport(ctx.dir, { review: true });
  expect(await slugs()).toEqual(["alpha", "topic"]);
  await writeFile(source("alpha.md"), "# Alpha\n\nAlpha evidence, changed.");
  await writeFile(source("sample.md"), "# Topic\n\nTopic evidence, changed.");
});

describe("a live compile over pending proposals", () => {
  it("keeps every proposal when a later page's model call fails", async () => {
    const before = await listCandidates(ctx.dir);
    // Not retried: a retry could outlive the test and its mocks.
    mockProvider(() => { throw fatal("Topic"); });
    await expect(compileAndReport(ctx.dir, { concurrency: 1 })).rejects.toThrow("Topic");
    expect(existsSync(conceptPage(ctx.dir, "alpha"))).toBe(false);
    expect(await listCandidates(ctx.dir)).toEqual(before);
  });

  it("replaces them once their pages are written", async () => {
    expect((await compileAndReport(ctx.dir, { concurrency: 1 })).errors).toEqual([]);
    expect(await readFile(conceptPage(ctx.dir, "alpha"), "utf8")).toContain("Alpha body.");
    expect(await slugs()).toEqual([]);
  });

  it("keeps the proposal of a page that failed validation, and replaces the other", async () => {
    mockProvider(() => "   ");
    expect((await compileAndReport(ctx.dir, { concurrency: 1 })).errors).toHaveLength(1);
    expect(await slugs()).toEqual(["topic"]);
  });
});
