/**
 * Tests for `attestPageSources` — the supported seam for an AUTHORED concept
 * page to register the exact source versions it was written from.
 *
 * Covers one real source-change witness through the public SDK surfaces
 * (status, export, refresh plan), re-attestation after a revision, the
 * refusals for missing or mismatched references, that an attestation never
 * disturbs ownership the compiler recorded, and that the compiler's own state
 * writers neither erase an attestation nor leave a page falsely fresh. No
 * provider is involved.
 */

import { describe, it, expect } from "bun:test";
import { existsSync } from "fs";
import { rm } from "fs/promises";
import path from "path";
import { createWiki, AttestationRefusedError } from "../src/index.js";
import { resolveStaleRefresh } from "../src/compiler/refresh-plan.js";
import { makeLintTempRoot, type LintTempRoot } from "./fixtures/lint-temp-root.js";
import { readPersistedState, sha256Hex, writeSourceState } from "./fixtures/state-json.js";
import { removeSourceState, updateSourceState } from "../src/utils/state.js";

const SLUG = "case-summary";
const STATUS_V1 = "Case is waiting on a part.";
const JOB_V1 = "Workshop job: part arrived.";
const page = (body: string): string =>
  `---\ntitle: Case summary\nsummary: s\nsources: [status.md, job.md]\n---\n${body}\n`;

interface Project { fixture: LintTempRoot; pageText: string }

/** A project with one authored page and the two sources it was written from. */
async function authoredProject(label: string): Promise<Project> {
  const fixture = await makeLintTempRoot(`attest-${label}`);
  const pageText = page("Authored summary of the case, written by hand from both sources.");
  await fixture.writeConceptPage(SLUG, pageText);
  await fixture.writeSourceFile("status.md", STATUS_V1);
  await fixture.writeSourceFile("job.md", JOB_V1);
  return { fixture, pageText };
}

const refs = (status = STATUS_V1, job = JOB_V1) => [
  { file: "status.md", hash: sha256Hex(status) },
  { file: "job.md", hash: sha256Hex(job) },
];

/** The exported page record for the authored slug. */
async function exported(root: string) {
  const doc = await createWiki({ root }).exportJson({ projectId: "attest-test" });
  return doc.pages.find((p) => p.slug === SLUG)!;
}

/** Assert status.md keeps its compiled entry AND the page's attestation; returns the state. */
async function compiledEntryWithAttestation(root: string, compiled: { hash: string; concepts: string[] }) {
  const state = await readPersistedState(root);
  expect(state.sources["status.md"]).toMatchObject(compiled);
  expect(state.sources["status.md"].authored?.[SLUG].sourceHash).toBe(sha256Hex(STATUS_V1));
  return state;
}

async function refusal(run: Promise<unknown>): Promise<string> {
  const err = await run.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(AttestationRefusedError);
  return (err as AttestationRefusedError).reason;
}

describe("attestPageSources", () => {
  it("reports an attested page fresh, then stale once a source changes", async () => {
    const { fixture, pageText } = await authoredProject("witness");
    const wiki = createWiki({ root: fixture.root });
    expect((await exported(fixture.root)).freshnessStatus).toBe("unverified");

    await wiki.attestPageSources({ page: SLUG, pageHash: sha256Hex(pageText), sources: refs(), attestedBy: "test" });
    const fresh = await exported(fixture.root);
    expect(fresh.freshnessStatus).toBe("fresh");
    expect(fresh.sourceHashes).toEqual([sha256Hex(STATUS_V1), sha256Hex(JOB_V1)]);
    expect(fresh.sourceAttestation).toMatchObject({ kind: "caller-attested", pageHash: sha256Hex(pageText), attestedBy: "test" });
    expect((await wiki.status()).stalePages).toEqual([]);

    await fixture.writeSourceFile("status.md", "Case is repaired.");
    expect((await wiki.status()).stalePages).toEqual([SLUG]);
    expect((await exported(fixture.root)).freshnessStatus).toBe("stale");
    const { plan } = await resolveStaleRefresh(fixture.root);
    expect(plan!.authoredStalePages).toEqual([SLUG]);
    expect(plan!.recompiledPages).toEqual([]);
  });

  it("becomes fresh again only after the revised page is attested", async () => {
    const { fixture, pageText } = await authoredProject("reattest");
    const wiki = createWiki({ root: fixture.root });
    await wiki.attestPageSources({ page: SLUG, pageHash: sha256Hex(pageText), sources: refs() });
    await fixture.writeSourceFile("status.md", "Case is repaired.");
    const revised = page("Revised summary: the case is repaired.");
    await fixture.writeConceptPage(SLUG, revised);
    expect((await exported(fixture.root)).freshnessStatus).toBe("unverified");

    await wiki.attestPageSources({ page: `concepts/${SLUG}`, pageHash: sha256Hex(revised), sources: refs("Case is repaired.") });
    expect((await exported(fixture.root)).freshnessStatus).toBe("fresh");
    // Attestation is not a compile: both sources stay pending compile work.
    expect((await wiki.status()).pendingChanges).toEqual([
      { file: "job.md", status: "changed" },
      { file: "status.md", status: "changed" },
    ]);
  });

  it("refuses mismatched or missing references and writes nothing", async () => {
    const { fixture, pageText } = await authoredProject("refuse");
    const wiki = createWiki({ root: fixture.root });
    const pageHash = sha256Hex(pageText);
    const attest = (overrides: object) => wiki.attestPageSources({ page: SLUG, pageHash, sources: refs(), ...overrides });

    expect(await refusal(attest({ sources: refs("not what is on disk") }))).toBe("source-hash-mismatch");
    expect(await refusal(attest({ pageHash: sha256Hex("another page") }))).toBe("page-hash-mismatch");
    expect(await refusal(attest({ sources: [refs()[0]] }))).toBe("frontmatter-sources-mismatch");
    expect(await refusal(attest({ page: "queries/some-answer" }))).toBe("unsupported-target");
    expect(await refusal(attest({ page: "missing-page" }))).toBe("page-missing");
    expect(existsSync(path.join(fixture.root, ".llmwiki", "state.json"))).toBe(false);
  });

  it("refuses a source that is not on disk", async () => {
    const fixture = await makeLintTempRoot("attest-missing-source");
    const pageText = page("Authored summary.");
    await fixture.writeConceptPage(SLUG, pageText);
    await fixture.writeSourceFile("status.md", STATUS_V1);
    const run = createWiki({ root: fixture.root }).attestPageSources({ page: SLUG, pageHash: sha256Hex(pageText), sources: refs() });
    expect(await refusal(run)).toBe("source-missing");
  });

  it("leaves compiler-recorded ownership untouched and refuses compiler-owned pages", async () => {
    const { fixture, pageText } = await authoredProject("ownership");
    const compiled = { hash: sha256Hex("an older compile"), concepts: ["compiled-topic"] };
    await writeSourceState(fixture.root, { "status.md": compiled });
    const wiki = createWiki({ root: fixture.root });
    await wiki.attestPageSources({ page: SLUG, pageHash: sha256Hex(pageText), sources: refs() });

    const state = await compiledEntryWithAttestation(fixture.root, compiled);
    expect(state.sources["job.md"].concepts).toEqual([]);

    await fixture.writeConceptPage("compiled-topic", `---\ntitle: T\nsummary: s\nsources: [status.md]\n---\nbody\n`);
    const owned = wiki.attestPageSources({
      page: "compiled-topic",
      pageHash: sha256Hex(`---\ntitle: T\nsummary: s\nsources: [status.md]\n---\nbody\n`),
      sources: [refs()[0]],
    });
    expect(await refusal(owned)).toBe("page-compiler-owned");
  });

  it("survives a compile write to the same source, and stays attested but never fresh once a source is removed", async () => {
    const { fixture, pageText } = await authoredProject("coexist");
    const wiki = createWiki({ root: fixture.root });
    await wiki.attestPageSources({ page: SLUG, pageHash: sha256Hex(pageText), sources: refs() });

    // What compile writes after it processes status.md and extracts a concept from it.
    const compiled = { hash: sha256Hex(STATUS_V1), concepts: ["compiled-topic"], compiledAt: "2026-01-01T00:00:00.000Z" };
    await updateSourceState(fixture.root, "status.md", compiled);
    await compiledEntryWithAttestation(fixture.root, compiled);
    expect((await exported(fixture.root)).freshnessStatus).toBe("fresh");

    // What `rm` does: the file goes and the entry is reduced to its attestation, so the page reads stale.
    await rm(path.join(fixture.root, "sources", "status.md"));
    await removeSourceState(fixture.root, "status.md");
    expect((await exported(fixture.root)).freshnessStatus).toBe("stale");
    expect((await resolveStaleRefresh(fixture.root)).plan!.authoredStalePages).toEqual([SLUG]);
  });
});
