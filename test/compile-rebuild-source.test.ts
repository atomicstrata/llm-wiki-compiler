/**
 * @file test/compile-rebuild-source.test.ts
 * @description `compile --rebuild-source` on the incumbent (classic) compile,
 * with a mocked provider (no network):
 * - a stable completed-empty source is extracted again without a content edit;
 * - a forced source never reuses its committed extraction snapshot, while its
 *   unchanged shared owner still may, and the shared page is regenerated;
 * - the request is ADDITIVE: unrelated new, changed and deleted sources are
 *   still compiled in the same run;
 * - the selection is normalized and deduplicated.
 */

import { rm } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { mocked } from "./fixtures/provider-double.js";
import { compileAndReport } from "../src/compiler/index.js";
import { normalizeRebuildSources, RebuildSourceError, MAX_REBUILD_SOURCES } from "../src/compiler/rebuild-sources.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { readState } from "../src/utils/state.js";
import { stubProvider, useEmptyExtractionProject } from "./fixtures/empty-extraction-project.js";

const { ctx, writeSource, readPage } = useEmptyExtractionProject("rebuild-source");

/** The extraction prompts that carried `file`'s text (each source starts with `# <file>`). */
const promptsFor = (prompts: string[], file: string): number => prompts.filter((prompt) => prompt.includes(`# ${file}\n`)).length;

/** Compile `a.md` and `b.md` sharing one concept, plus an unrelated `c.md`, then clear the call log. */
async function sharedProject(calls: ReturnType<typeof stubProvider>): Promise<void> {
  await writeSource("a.md", "Shared Topic");
  await writeSource("b.md", "Shared Topic");
  await writeSource("c.md", "Other Idea");
  await compileAndReport(ctx.dir);
  calls.extractions.length = 0;
  calls.pages.length = 0;
}

describe("compile --rebuild-source (classic)", () => {
  it("extracts a stable completed-empty source again without a content edit", async () => {
    // An explicit empty answer is a completed result only in the opt-in no-pages-limit extraction mode.
    const calls = stubProvider();
    await writeSource("a.md", "!empty");
    await compileAndReport(ctx.dir, { noPagesLimit: true });
    expect((await compileAndReport(ctx.dir, { noPagesLimit: true })).compiled).toBe(0);
    calls.extractions.length = 0;
    mocked(AnthropicProvider.prototype.toolCall).mockImplementationOnce(async (system) => {
      calls.extractions.push(system);
      return JSON.stringify({ concepts: [{ concept: "Late Idea", summary: "Late Idea summary.", is_new: true }] });
    });
    const result = await compileAndReport(ctx.dir, { noPagesLimit: true, rebuildSources: ["./a.md"] });
    expect(result).toMatchObject({ compiled: 1, errors: [], pages: ["late-idea"] });
    expect(calls.extractions).toHaveLength(1);
    expect((await readState(ctx.dir)).sources["a.md"]!.concepts).toEqual(["late-idea"]);
  });

  it("re-extracts the forced source fresh while its unchanged shared owner may reuse its snapshot", async () => {
    const calls = stubProvider();
    await sharedProject(calls);
    const result = await compileAndReport(ctx.dir, { rebuildSources: ["a.md"] });
    expect(result).toMatchObject({ compiled: 2, errors: [], pages: ["shared-topic"] });
    expect(promptsFor(calls.extractions, "a.md")).toBe(1);
    expect(promptsFor(calls.extractions, "b.md")).toBe(0);
    expect(promptsFor(calls.extractions, "c.md")).toBe(0);
    expect(calls.pages).toHaveLength(1);
    expect((await readPage("shared-topic")).meta.sources).toEqual(["a.md", "b.md"]);
  });

  it("still compiles unrelated new, changed and deleted sources (the request is additive)", async () => {
    const calls = stubProvider();
    await writeSource("d.md", "Doomed Idea");
    await sharedProject(calls);
    await writeSource("c.md", "Other Idea, Extra Idea");
    await writeSource("e.md", "Fresh Idea");
    await rm(path.join(ctx.dir, "sources", "d.md"));
    const result = await compileAndReport(ctx.dir, { rebuildSources: ["a.md"] });
    expect(result).toMatchObject({ deleted: 1, errors: [] });
    for (const file of ["a.md", "c.md", "e.md"]) expect(promptsFor(calls.extractions, file)).toBe(1);
    // The unchanged co-owner of the shared page keeps its saved extraction, although a source was deleted.
    expect(promptsFor(calls.extractions, "b.md")).toBe(0);
    expect(result.pages).toEqual(expect.arrayContaining(["shared-topic", "extra-idea", "fresh-idea"]));
    expect(Object.keys((await readState(ctx.dir)).sources).sort()).toEqual(["a.md", "b.md", "c.md", "e.md"]);
  });

  it("normalizes, deduplicates and sorts the selection, and refuses an empty or oversized one", () => {
    expect(normalizeRebuildSources(["./b.md", "a.md", "b.md", "././a.md"])).toEqual(["a.md", "b.md"]);
    expect(() => normalizeRebuildSources([])).toThrow(RebuildSourceError);
    const many = Array.from({ length: MAX_REBUILD_SOURCES + 1 }, (_, index) => `s${index}.md`);
    expect(() => normalizeRebuildSources(many)).toThrow(/at most/);
  });
});
