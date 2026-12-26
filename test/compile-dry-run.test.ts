/**
 * @file test/compile-dry-run.test.ts
 * @description `compile --dry-run` on the incumbent (classic) compile: the
 * plan names what the next compile extracts and generates, with NO model call,
 * NO provider credential and not one byte of the project changed, including
 * a corrupt `state.json` (reported, never backed up) and a pending review
 * candidate; its scheduled extractions match what the real compile does, and
 * its page figure is an ownership-based estimate a dropped concept decreases.
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { mocked } from "./fixtures/provider-double.js";
import { compileDryRun } from "../src/compiler/compile-dry-run.js";
import { ADDITIVE_SCOPE } from "../src/compiler/dry-run-plan.js";
import { compileAndReport } from "../src/compiler/index.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { readState } from "../src/utils/state.js";
import { stubProvider, useEmptyExtractionProject } from "./fixtures/empty-extraction-project.js";
import { expectTreeUnchanged } from "./fixtures/tree-snapshot.js";

const { ctx, writeSource } = useEmptyExtractionProject("dry-run");

/** Compile `a.md` and `b.md` sharing a concept plus an unrelated `c.md`; then forbid every model call and drop the credential. */
async function compiledThenOffline(): Promise<ReturnType<typeof stubProvider>> {
  const calls = stubProvider();
  await writeSource("a.md", "Shared Topic");
  await writeSource("b.md", "Shared Topic");
  await writeSource("c.md", "Other Idea");
  await compileAndReport(ctx.dir);
  mocked(AnthropicProvider.prototype.toolCall).mockImplementation(async () => { throw new Error("a dry run called the model"); });
  mocked(AnthropicProvider.prototype.complete).mockImplementation(async () => { throw new Error("a dry run called the model"); });
  delete process.env.ANTHROPIC_API_KEY;
  return calls;
}

describe("compile --dry-run (classic)", () => {
  it("plans a forced rebuild with its shared owner, calling no model and writing nothing", async () => {
    await compiledThenOffline();
    const plan = await expectTreeUnchanged(ctx.dir, () => compileDryRun(ctx.dir, { rebuildSources: ["a.md"] }));
    expect(plan).toMatchObject({
      dryRun: true, mode: "classic", scope: ADDITIVE_SCOPE, selected: [{ file: "a.md", detected: "unchanged" }],
      counts: { listed: 3, unchanged: 3, forced: 1, direct: 1, affected: 1, toExtract: 2, reuseEligible: 1, deleted: 0 },
      affected: { total: 1, items: ["b.md"], truncated: false }, ownershipPages: { total: 1, items: ["shared-topic"] },
      estimates: { extractionsScheduled: 2, reuseEligible: 1, pagesByCurrentOwnership: 1 }, verdict: "a compile would run this plan", warnings: [],
    });
    expect(plan.flags.length).toBeGreaterThan(0);
    expect(plan.estimates.basis.join(" ")).toMatch(/may DECREASE.*or INCREASE/);
  });

  it("matches what the real compile then does", async () => {
    const calls = await compiledThenOffline();
    await writeSource("c.md", "Other Idea, Extra Idea");
    const plan = await compileDryRun(ctx.dir, { rebuildSources: ["a.md"] });
    process.env.ANTHROPIC_API_KEY = "test-key";
    calls.extractions.length = 0;
    calls.pages.length = 0;
    stubProvider();
    const result = await compileAndReport(ctx.dir, { rebuildSources: ["a.md"] });
    expect(result.compiled).toBe(plan.counts.toExtract);
    expect(plan.counts).toMatchObject({ changed: 1, direct: 2, affected: 1 });
    expect(plan.ownershipPages.items).toEqual(["other-idea", "shared-topic"]);
  });

  it("reports a corrupt state.json without backing it up", async () => {
    await compiledThenOffline();
    await writeFile(path.join(ctx.dir, ".llmwiki", "state.json"), "{ not json");
    const plan = await expectTreeUnchanged(ctx.dir, () => compileDryRun(ctx.dir));
    expect(plan.counts).toMatchObject({ new: 3, toExtract: 3 });
    expect(plan.warnings.join(" ")).toMatch(/state\.json is corrupt/);
  });

  it("reads a pending review candidate without demoting a forced source or touching the queue", async () => {
    const calls = stubProvider();
    await compileAndReport(ctx.dir);
    await writeSource("a.md", "Solo Idea, Second Idea");
    await compileAndReport(ctx.dir, { review: true });
    calls.extractions.length = 0;
    const [ordinary, forced] = await expectTreeUnchanged(ctx.dir, async () => [await compileDryRun(ctx.dir), await compileDryRun(ctx.dir, { rebuildSources: ["a.md"] })]);
    expect(calls.extractions).toEqual([]);
    expect([ordinary.counts.direct, forced.counts.direct]).toEqual([0, 1]);
  });

  it("estimates pages by current ownership, which a dropped concept then decreases", async () => {
    const calls = stubProvider();
    await writeSource("a.md", "Solo Idea, Gone Idea");
    await compileAndReport(ctx.dir);
    const plan = await compileDryRun(ctx.dir, { rebuildSources: ["a.md"] });
    expect(plan.ownershipPages.items).toEqual(["gone-idea", "solo-idea"]);
    calls.pages.length = 0;
    mocked(AnthropicProvider.prototype.toolCall).mockImplementationOnce(async () =>
      JSON.stringify({ withdrawn_slugs: ["gone-idea"], concepts: [{ concept: "Solo Idea", summary: "Solo Idea summary.", is_new: false }] }));
    const result = await compileAndReport(ctx.dir, { rebuildSources: ["a.md"] });
    expect(result.errors).toEqual([]);
    expect(calls.pages).toHaveLength(1);
    expect(calls.pages.length).toBeLessThan(plan.estimates.pagesByCurrentOwnership);
    expect((await readState(ctx.dir)).sources["a.md"]!.concepts).toEqual(["solo-idea"]);
  });

  it("refuses an unknown rebuild id or a batch-run option exactly as a compile does", async () => {
    await compiledThenOffline();
    await expect(compileDryRun(ctx.dir, { rebuildSources: ["nope.md"] })).rejects.toThrow(/does not exist/);
    await expect(compileDryRun(ctx.dir, { restart: true })).rejects.toThrow(/apply only to a real batch run/);
  });
});
