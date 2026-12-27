/**
 * @file test/compile-rebuild-source-refusals.test.ts
 * @description What `compile --rebuild-source` refuses, and how it meets the
 * review queue, on the incumbent compile (mocked provider, no network):
 * - a malformed, escaping, unknown, non-Markdown, nested-while-not-recursive,
 *   excluded, linked or non-regular id refuses before ANY effect: no model
 *   call and not one byte of the project changed;
 * - a pending review candidate with the source's current bytes demotes an
 *   ordinary run but never a forced one, and a forced review run still
 *   writes no live page or compile state.
 */

import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { compileAndReport } from "../src/compiler/index.js";
import { readState } from "../src/utils/state.js";
import { expectPlainSkipsForcedRuns, stubProvider, useEmptyExtractionProject } from "./fixtures/empty-extraction-project.js";
import { expectTreeUnchanged } from "./fixtures/tree-snapshot.js";

const { ctx, writeSource, readPage } = useEmptyExtractionProject("rebuild-refusals");

/** Ids that must refuse, and the message each refusal names. */
const REFUSED: ReadonlyArray<readonly [string, RegExp]> = [
  ["../outside.md", /not a source-relative path/],
  ["/abs/a.md", /not a source-relative path/],
  ["sub/../a.md", /not a source-relative path/],
  ["missing.md", /does not exist/],
  ["notes.txt", /not a Markdown source/],
  ["sub/nested.md", /excluded by the project's source selection/],
  ["skip.md", /excluded by the project's source selection/],
  ["link.md", /is a link/],
  ["dir.md", /is a link, sits under a linked directory, is not a regular file/],
];

/** Lay out every refused shape next to the compiled `a.md`. */
async function refusableLayout(): Promise<void> {
  const sources = path.join(ctx.dir, "sources");
  await writeFile(path.join(sources, "notes.txt"), "plain text");
  await mkdir(path.join(sources, "sub"));
  await writeFile(path.join(sources, "sub", "nested.md"), "# nested\n\nConcepts: Nested\n");
  await writeSource("skip.md", "Skipped Idea");
  await symlink(path.join(sources, "a.md"), path.join(sources, "link.md"));
  await mkdir(path.join(sources, "dir.md"));
  await writeFile(path.join(ctx.dir, ".llmwiki", "config.json"), JSON.stringify({ version: 1, sources: { exclude: ["skip.md"] } }));
}

describe("compile --rebuild-source refusals", () => {
  it.each(REFUSED)("refuses %s before any effect or model call", async (id, message) => {
    const calls = stubProvider();
    await refusableLayout();
    await expectTreeUnchanged(ctx.dir, async () => { await expect(compileAndReport(ctx.dir, { rebuildSources: ["a.md", id] })).rejects.toThrow(message); });
    expect(calls.extractions).toEqual([]);
  });
});

describe("compile --rebuild-source and pending review candidates", () => {
  /** Compile `a.md` live, change it, and leave a pending review candidate for its new bytes. */
  async function pendingCandidateForEdit(calls: ReturnType<typeof stubProvider>): Promise<string> {
    await compileAndReport(ctx.dir);
    const liveHash = (await readState(ctx.dir)).sources["a.md"]!.hash;
    await writeSource("a.md", "Solo Idea, Second Idea");
    expect((await compileAndReport(ctx.dir, { review: true })).candidates?.length ?? 0).toBeGreaterThan(0);
    calls.extractions.length = 0;
    return liveHash;
  }

  it("does not demote a forced review run, which still writes no live page or state", async () => {
    const calls = stubProvider();
    const liveHash = await pendingCandidateForEdit(calls);
    const page = await readPage("solo-idea");
    expect((await compileAndReport(ctx.dir, { review: true })).compiled).toBe(0);
    expect(calls.extractions).toEqual([]);
    const forced = await compileAndReport(ctx.dir, { review: true, rebuildSources: ["a.md"] });
    expect(forced.compiled).toBe(1);
    expect(calls.extractions).toHaveLength(1);
    expect((await readState(ctx.dir)).sources["a.md"]!.hash).toBe(liveHash);
    expect(await readPage("solo-idea")).toEqual(page);
  });

  it("does not demote a forced live run, which extracts and records the current bytes", async () => {
    const calls = stubProvider();
    const liveHash = await pendingCandidateForEdit(calls);
    await expectPlainSkipsForcedRuns(ctx.dir, calls, "a.md");
    expect((await readState(ctx.dir)).sources["a.md"]!.hash).not.toBe(liveHash);
  });
});
