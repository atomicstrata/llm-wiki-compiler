/**
 * @file test/batch/authored-removal.test.ts
 * @description An authored page's ownership is durable: once the LAST source it
 * was attested against is really removed (`rm`), a later source that extracts
 * the same slug must not take the page over. Classic and segmented projects are
 * driven through the same steps: attest a hand-written Alpha against its sole
 * source, remove that source, add a new source naming Alpha, compile. The page
 * bytes stay identical, the page reads stale (its attested source is gone),
 * the attestation survives, and the compiler never owns the slug.
 */

import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { createWiki } from "../../src/index.js";
import { acquireMutationLock } from "../../src/operation-bundles/lock-gate.js";
import { applyRemovalLocked, planRemoval } from "../../src/sources/removal.js";
import { releaseLock } from "../../src/utils/lock.js";
import { readState } from "../../src/utils/state.js";
import { sha256Hex as sha } from "../fixtures/state-json.js";
import { compileUnderTestProvider, freshRoot, modelCallCount, segment, sourceNaming, stubDeterministicProvider, useTestProvider, writeSources } from "./helpers.js";
import { afterEach, beforeEach } from "../config/storage-profile-hooks.js";

const TIMEOUT_MS = 900_000;
const OFF = { embeddings: false } as const;
const OLD_TEXT = sourceNaming("Old", "Alpha", "Gamma");
const NEW_TEXT = sourceNaming("New", "Alpha", "Beta");
const PAGE_TEXT = "---\ntitle: Alpha\nsummary: authored\nsources: [old.md]\n---\nWritten by hand.\n";

const roots: string[] = [];
let root = "";
beforeEach(() => useTestProvider());
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A project holding old.md and the authored page, attested against old.md. */
async function attestedProject(segmented: boolean): Promise<void> {
  root = await freshRoot("authored-removal");
  roots.push(root);
  await writeSources(root, { "old.md": OLD_TEXT });
  await writeFile(path.join(root, "wiki", "concepts", "alpha.md"), PAGE_TEXT);
  if (segmented) await segment(root);
  await createWiki({ root }).attestPageSources({ page: "alpha", pageHash: sha(PAGE_TEXT), sources: [{ file: "old.md", hash: sha(OLD_TEXT) }] });
}

/** What `llmwiki rm old.md` does: plan, then apply under the project lock. */
async function removeOldSource(): Promise<void> {
  const plan = await planRemoval(root, "old.md");
  expect(plan).not.toBeNull();
  expect(await acquireMutationLock(root, "ordinary")).toBe(true);
  try { await applyRemovalLocked(root, plan!); } finally { await releaseLock(root); }
}

/** Remove the sole attested source, add a new one naming Alpha, compile, and check what the page became. */
async function expectOwnershipSurvivesRemoval(segmented: boolean): Promise<void> {
  await attestedProject(segmented);
  await removeOldSource();
  expect(await readFile(path.join(root, "wiki", "concepts", "alpha.md"), "utf8")).toBe(PAGE_TEXT);

  await writeSources(root, { "new.md": NEW_TEXT });
  stubDeterministicProvider();
  await compileUnderTestProvider(root, OFF);

  expect(await readFile(path.join(root, "wiki", "concepts", "alpha.md"), "utf8")).toBe(PAGE_TEXT);
  expect(await readFile(path.join(root, "wiki", "concepts", "beta.md"), "utf8")).toContain("Body ");
  const state = await readState(root);
  expect(state.sources["new.md"]).toMatchObject({ hash: sha(NEW_TEXT), concepts: ["beta"] });
  expect(Object.values(state.sources).flatMap((entry) => entry.concepts)).not.toContain("alpha");
  expect(Object.values(state.sources).some((entry) => entry.authored?.alpha?.pageHash === sha(PAGE_TEXT))).toBe(true);
  expect((await createWiki({ root }).status()).stalePages).toEqual(["alpha"]);
}

describe("authored ownership after the last attested source is removed", () => {
  it("keeps the page for a new source naming the same slug (classic)", () => expectOwnershipSurvivesRemoval(false), TIMEOUT_MS);

  it("keeps the page for a new source naming the same slug (segmented)", () => expectOwnershipSurvivesRemoval(true), TIMEOUT_MS);

  for (const segmented of [false, true]) {
    it(`keeps it when the source file is deleted by hand and a compile retires it (${segmented ? "segmented" : "classic"})`, async () => {
      await attestedProject(segmented);
      stubDeterministicProvider();
      await compileUnderTestProvider(root, OFF);
      expect((await readState(root)).sources["old.md"]?.concepts).toEqual(["gamma"]);
      await rm(path.join(root, "sources", "old.md"));
      await compileUnderTestProvider(root, OFF);
      await writeSources(root, { "new.md": NEW_TEXT });
      await compileUnderTestProvider(root, OFF);
      expect(await readFile(path.join(root, "wiki", "concepts", "alpha.md"), "utf8")).toBe(PAGE_TEXT);
      expect(Object.values((await readState(root)).sources).flatMap((entry) => entry.concepts)).not.toContain("alpha");
    }, TIMEOUT_MS);
  }

  it("stops reporting the retired source as deleted, so an unchanged compile makes no model call", async () => {
    await attestedProject(false);
    await removeOldSource();
    stubDeterministicProvider();
    const first = await compileUnderTestProvider(root, OFF);
    expect(first.deleted).toBe(0);
    expect(modelCallCount()).toBe(0);
  }, TIMEOUT_MS);
});
