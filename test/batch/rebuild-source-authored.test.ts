/**
 * @file test/batch/rebuild-source-authored.test.ts
 * @description An explicit `--rebuild-source` of a source that has an attested
 * authored page re-extracts that source (the model is called again although it
 * is unchanged) yet never overwrites, owns or drops the authored page: its
 * bytes, its attestation and the compiler's ownership of the other concept all
 * survive the forced rebuild, on a segmented project and on a plain one.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { createWiki } from "../../src/index.js";
import { readState } from "../../src/utils/state.js";
import { compileUnderTestProvider, modelCallCount, segment, stubDeterministicProvider } from "./helpers.js";
import { OFF, PAGE_TEXT, SOURCE_TEXT, TIMEOUT_MS, attestAuthored, registerAuthoredHooks, sha, writeAuthoredProject } from "./authored-fixture.js";

let root = "";
registerAuthoredHooks(() => root);

/** A project holding s.md (Alpha, Beta) and the attested authored alpha page, optionally segmented. */
async function attestedProject(segmented: boolean): Promise<void> {
  root = await writeAuthoredProject("rebuild-authored");
  await attestAuthored(root);
  if (segmented) await segment(root);
  stubDeterministicProvider();
}

/** The authored page's bytes and attestation are intact, Beta is compiler-owned, and nothing is pending or stale. */
async function expectAuthoredIntact(): Promise<void> {
  expect(await readFile(path.join(root, "wiki", "concepts", "alpha.md"), "utf8")).toBe(PAGE_TEXT);
  const entry = (await readState(root)).sources["s.md"];
  expect(entry).toMatchObject({ hash: sha(SOURCE_TEXT), concepts: ["beta"] });
  expect(entry.authored?.alpha).toMatchObject({ pageHash: sha(PAGE_TEXT), sourceHash: sha(SOURCE_TEXT) });
  const status = await createWiki({ root }).status();
  expect([status.pendingChanges, status.stalePages]).toEqual([[], []]);
}

describe("forced rebuild of a source with an attested authored page", () => {
  for (const [name, segmented] of [["segmented", true], ["plain", false]] as const) {
    it(`re-extracts the source but keeps the authored page and attestation (${name})`, async () => {
      await attestedProject(segmented);
      await compileUnderTestProvider(root, OFF);
      await expectAuthoredIntact();

      const callsBefore = modelCallCount();
      await compileUnderTestProvider(root, { ...OFF, rebuildSources: ["s.md"] });
      expect(modelCallCount()).toBeGreaterThan(callsBefore);
      await expectAuthoredIntact();
    }, TIMEOUT_MS);
  }
});
