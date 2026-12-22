/**
 * @file test/batch/parity-changes.test.ts
 * @description The batch compile leaves exactly what the classic compile
 * leaves across CHANGES: an edit plus a deletion whose concept a surviving
 * source still owns, a changed source withdrawing an old concept, and an
 * extraction failure (a freeze) retried after it is fixed. Each case runs
 * several compiles of both twins, so on slow storage this file needs many
 * minutes and is run in the full suite.
 */

import { readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { parseFrontmatter } from "../../src/utils/markdown.js";
import { readState } from "../../src/utils/state.js";
import { sourceNaming } from "./helpers.js";
import { PARITY_TIMEOUT_MS, SOURCES, useParityTwin } from "./parity-fixture.js";

const twin = useParityTwin();

describe("batch compile parity: changes", () => {
  it("matches an edit plus a deletion whose concept a survivor still owns", async () => {
    await twin.start(SOURCES);
    await twin.compileBoth(2);
    await twin.onBoth((root) => writeFile(path.join(root, "sources", "beta.md"), sourceNaming("Beta", "Beta Only", "Shared Idea")));
    await twin.onBoth((root) => unlink(path.join(root, "sources", "gamma.md")));
    await twin.compileBoth(1);
  }, PARITY_TIMEOUT_MS);

  it("matches a changed source withdrawing a concept it no longer yields", async () => {
    await twin.start(SOURCES);
    await twin.compileBoth(2);
    const updated = sourceNaming("Beta", "Beta New") + "Withdrawn: beta-only\n";
    await twin.onBoth((root) => writeFile(path.join(root, "sources", "beta.md"), updated));
    await twin.compileBoth(1);
    await twin.onBoth(async (root) => {
      const page = await readFile(path.join(root, "wiki/concepts/beta-only.md"), "utf8");
      expect(parseFrontmatter(page).meta.orphaned).toBe(true);
    });
  }, PARITY_TIMEOUT_MS);

  it("matches an extraction failure (a freeze) and its retry", async () => {
    await twin.start(SOURCES);
    await twin.compileBoth(3);
    await twin.onBoth((root) => writeFile(path.join(root, "sources", "alpha.md"), sourceNaming("Alpha", "!fail")));
    await twin.compileBoth(2);
    await twin.onBoth(async (root) => {
      expect((await readState(root)).sources["alpha.md"].hash).toBe("");
    });
    const recovered = sourceNaming("Alpha", "Shared Idea", "Alpha Only");
    await twin.onBoth((root) => writeFile(path.join(root, "sources", "alpha.md"), recovered));
    await twin.compileBoth(2);
    await twin.onBoth(async (root) => {
      const state = await readState(root);
      expect(state.sources["alpha.md"].hash).not.toBe("");
      expect(state.sources["alpha.md"].concepts).toEqual(["shared-idea", "alpha-only"]);
      expect(state.frozenSlugs ?? []).toEqual([]);
    });
  }, PARITY_TIMEOUT_MS);
});
