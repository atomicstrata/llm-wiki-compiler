/**
 * @file test/attest-compile-progress.test.ts
 * @description Attestation must never advance the compiler's own progress.
 * An entry's `hash` and `compiledAt` say which source version a compile
 * processed; the compiler treats a matching hash as "unchanged" and skips the
 * source. Attesting an authored page records the page's freshness separately
 * (`authored`), so a source nobody compiled, or one edited since an empty
 * compile, must stay pending after attestation.
 */

import { describe, it, expect } from "bun:test";
import { createWiki } from "../src/index.js";
import { changesFromHashes, TOP_LEVEL_SOURCE_SELECTION } from "../src/compiler/hasher.js";
import { makeLintTempRoot } from "./fixtures/lint-temp-root.js";
import { readPersistedState, sha256Hex, writeSourceState } from "./fixtures/state-json.js";

const SLUG = "note";
const V1 = "First version of the source.";
const V2 = "Edited version of the source.";
const COMPILED_AT = "t";
const page = (body: string): string => `---\ntitle: Note\nsummary: s\nsources: [s.md]\n---\n${body}\n`;

/** One authored page over `s.md`, whose text is `sourceText`. */
async function project(sourceText: string, pageBody = "Authored.") {
  const fixture = await makeLintTempRoot("attest-progress");
  const pageText = page(pageBody);
  await fixture.writeConceptPage(SLUG, pageText);
  await fixture.writeSourceFile("s.md", sourceText);
  return { fixture, pageText, wiki: createWiki({ root: fixture.root }) };
}

/** How the compiler would classify `s.md` (current text `text`) against the persisted state. */
async function compilerView(root: string, text: string): Promise<string> {
  const state = await readPersistedState(root);
  return changesFromHashes([{ file: "s.md", hash: sha256Hex(text) }], state, TOP_LEVEL_SOURCE_SELECTION)[0].status;
}

describe("attestation does not advance compiler progress", () => {
  it("leaves a never-compiled source pending for the compiler and for status", async () => {
    const { fixture, pageText, wiki } = await project(V1);
    await wiki.attestPageSources({ page: SLUG, pageHash: sha256Hex(pageText), sources: [{ file: "s.md", hash: sha256Hex(V1) }] });

    expect(await compilerView(fixture.root, V1)).not.toBe("unchanged");
    const entry = (await readPersistedState(fixture.root)).sources["s.md"];
    expect(entry.compiledAt).toBe("");
    expect((await wiki.status()).pendingChanges.map((c) => c.file)).toEqual(["s.md"]);
    expect((await wiki.status()).stalePages).toEqual([]);
  });

  it("keeps the compiler hash and compiledAt of an edited, previously compiled empty result", async () => {
    const { fixture, pageText, wiki } = await project(V2);
    const compiled = { hash: sha256Hex(V1), concepts: [] as string[] };
    await writeSourceState(fixture.root, { "s.md": compiled });
    await wiki.attestPageSources({ page: SLUG, pageHash: sha256Hex(pageText), sources: [{ file: "s.md", hash: sha256Hex(V2) }] });

    const entry = (await readPersistedState(fixture.root)).sources["s.md"];
    expect(entry).toMatchObject({ hash: compiled.hash, compiledAt: COMPILED_AT, concepts: [] });
    expect(entry.authored?.[SLUG].sourceHash).toBe(sha256Hex(V2));
    expect(await compilerView(fixture.root, V2)).toBe("changed");
    expect((await wiki.status()).pendingChanges.map((c) => c.file)).toEqual(["s.md"]);
  });

  it("keeps the source pending when the page is re-attested after the source is edited", async () => {
    const { fixture, pageText, wiki } = await project(V1);
    await wiki.attestPageSources({ page: SLUG, pageHash: sha256Hex(pageText), sources: [{ file: "s.md", hash: sha256Hex(V1) }] });
    await fixture.writeSourceFile("s.md", V2);
    const revised = page("Revised.");
    await fixture.writeConceptPage(SLUG, revised);
    await wiki.attestPageSources({ page: SLUG, pageHash: sha256Hex(revised), sources: [{ file: "s.md", hash: sha256Hex(V2) }] });

    expect(await compilerView(fixture.root, V2)).not.toBe("unchanged");
    expect((await wiki.status()).pendingChanges.map((c) => c.file)).toEqual(["s.md"]);
    expect((await wiki.status()).stalePages).toEqual([]);
  });
});
