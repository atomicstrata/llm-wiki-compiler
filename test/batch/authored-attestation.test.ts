/**
 * @file test/batch/authored-attestation.test.ts
 * @description A batch (segmented) compile never overwrites, owns or drops an
 * authored page attested against a source, in either order of segmenting and
 * attesting, even when ANOTHER source also extracts the attested slug, and
 * across an interrupted-and-resumed run. The page bytes, the attestation, the
 * compiler's ownership of the remaining concept and the pending progress are
 * asserted on the segmented compile state.
 */

import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { createWiki } from "../../src/index.js";
import { readState } from "../../src/utils/state.js";
import { compileUnderTestProvider, failAdvanceInto, freshRoot, modelCallCount, segment, stubDeterministicProvider, useTestProvider, writeSources, sourceNaming } from "./helpers.js";
import { afterEach, beforeEach } from "../config/storage-profile-hooks.js";

const TIMEOUT_MS = 900_000;
const OFF = { embeddings: false } as const;
const SOURCE_TEXT = sourceNaming("S", "Alpha", "Beta");
const PAGE_TEXT = "---\ntitle: Alpha\nsummary: authored\nsources: [s.md]\n---\nWritten by hand.\n";
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

let root = "";
beforeEach(() => useTestProvider());
afterEach(async () => { vi.restoreAllMocks(); if (root) await rm(root, { recursive: true, force: true }); });

/** A plain project holding s.md (Alpha, Beta) and the authored alpha page, not yet attested. */
async function authoredProject(extra: Record<string, string> = {}): Promise<void> {
  root = await freshRoot("authored");
  await writeSources(root, { "s.md": SOURCE_TEXT, ...extra });
  await writeFile(path.join(root, "wiki", "concepts", "alpha.md"), PAGE_TEXT);
}

const attest = () => createWiki({ root }).attestPageSources({ page: "alpha", pageHash: sha(PAGE_TEXT), sources: [{ file: "s.md", hash: sha(SOURCE_TEXT) }] });

/** After the compile: authored bytes and attestation kept, Beta compiled and owned, nothing pending. */
async function expectAuthoredPreserved(stillPending: string[] = []): Promise<void> {
  expect(await readFile(path.join(root, "wiki", "concepts", "alpha.md"), "utf8")).toBe(PAGE_TEXT);
  expect(await readFile(path.join(root, "wiki", "concepts", "beta.md"), "utf8")).toContain("Body ");
  const entry = (await readState(root)).sources["s.md"];
  expect(entry).toMatchObject({ hash: sha(SOURCE_TEXT), concepts: ["beta"] });
  expect(entry.compiledAt).not.toBe("");
  expect(entry.authored?.alpha).toMatchObject({ pageHash: sha(PAGE_TEXT), sourceHash: sha(SOURCE_TEXT) });
  const status = await createWiki({ root }).status();
  expect([status.pendingChanges.map((change) => change.file), status.stalePages]).toEqual([stillPending, []]);
}

describe("batch compile with an attested authored page", () => {
  it("keeps it when the project is attested, then segmented", async () => {
    await authoredProject();
    await attest();
    await segment(root);
    stubDeterministicProvider();
    await compileUnderTestProvider(root, OFF);
    await expectAuthoredPreserved();
  }, TIMEOUT_MS);

  it("keeps it when the project is segmented, then attested", async () => {
    await authoredProject();
    await segment(root);
    await attest();
    stubDeterministicProvider();
    await compileUnderTestProvider(root, OFF);
    await expectAuthoredPreserved();
  }, TIMEOUT_MS);

  it("records a source whose every concept is the attested slug as compiled, so a second compile makes no model call", async () => {
    await authoredProject({ "t.md": sourceNaming("T", "Alpha") });
    await segment(root);
    await attest();
    stubDeterministicProvider();
    await compileUnderTestProvider(root, OFF);
    await expectAuthoredPreserved();
    expect((await readState(root)).sources["t.md"]).toMatchObject({ hash: sha(sourceNaming("T", "Alpha")), concepts: [] });

    const callsBefore = modelCallCount();
    await compileUnderTestProvider(root, OFF);
    expect(modelCallCount()).toBe(callsBefore);
    await expectAuthoredPreserved();
  }, TIMEOUT_MS);

  it("still retries a genuinely failed extraction next to a fully protected source", async () => {
    await authoredProject({ "t.md": sourceNaming("T", "Alpha"), "u.md": sourceNaming("U", "!fail") });
    await segment(root);
    await attest();
    stubDeterministicProvider();
    await compileUnderTestProvider(root, OFF);
    await expectAuthoredPreserved(["u.md"]);

    const callsBefore = modelCallCount();
    await compileUnderTestProvider(root, OFF);
    expect(modelCallCount()).toBeGreaterThan(callsBefore);
    await expectAuthoredPreserved(["u.md"]);
  }, TIMEOUT_MS);

  it("keeps it across an interrupted run that is resumed", async () => {
    await authoredProject();
    await segment(root);
    await attest();
    stubDeterministicProvider();
    failAdvanceInto("plan-state");
    await expect(compileUnderTestProvider(root, { batchSize: 1, ...OFF })).rejects.toThrow("injected failure before plan-state");
    await compileUnderTestProvider(root, OFF);
    await expectAuthoredPreserved();
  }, TIMEOUT_MS);
});
