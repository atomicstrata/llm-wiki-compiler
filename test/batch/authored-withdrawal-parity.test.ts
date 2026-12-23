/**
 * @file test/batch/authored-withdrawal-parity.test.ts
 * @description A source that owned a concept and is then edited so its only
 * concept is an attested authored page withdraws the old concept exactly as
 * the classic compile does: the batch compile leaves what the classic compile
 * leaves (pages, ownership, state, attestation), on twin projects.
 */

import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { createWiki } from "../../src/index.js";
import { compileUnderTestProvider, makeTwin, snapshotOf, sourceNaming, stubDeterministicProvider, TWIN_CASE_TIMEOUT_MS, useTwinFixture, type Twin } from "./helpers.js";

const OFF = { embeddings: false } as const;
const PAGE_TEXT = "---\ntitle: Alpha\nsummary: authored\nsources: [a.md]\n---\nWritten by hand.\n";
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

let twin: Twin;
useTwinFixture(() => twin);

describe("batch compile withdrawal when every concept is protected", () => {
  it("matches the classic compile", async () => {
    twin = await makeTwin({ "a.md": sourceNaming("A", "Gamma") });
    stubDeterministicProvider();
    for (const root of [twin.plain, twin.segmented]) await compileUnderTestProvider(root, OFF);
    const edited = sourceNaming("A", "Alpha");
    for (const root of [twin.plain, twin.segmented]) {
      await writeFile(path.join(root, "wiki", "concepts", "alpha.md"), PAGE_TEXT);
      await writeFile(path.join(root, "sources", "a.md"), edited);
      await createWiki({ root }).attestPageSources({ page: "alpha", pageHash: sha(PAGE_TEXT), sources: [{ file: "a.md", hash: sha(edited) }] });
    }
    for (const root of [twin.plain, twin.segmented]) await compileUnderTestProvider(root, OFF);
    // The two twins attested at different instants; every other byte must match.
    const comparable = async (root: string): Promise<string> => JSON.stringify(await snapshotOf(root)).replace(/"attestedAt":"[^"]*"/g, '"attestedAt":"<time>"');
    expect(await comparable(twin.segmented)).toBe(await comparable(twin.plain));
    const concepts = (await snapshotOf(twin.segmented) as { concepts: Record<string, string> }).concepts;
    expect(concepts["alpha.md"]).toBe(PAGE_TEXT);
  }, TWIN_CASE_TIMEOUT_MS);
});
