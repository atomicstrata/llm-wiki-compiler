/**
 * @file test/scale/published-1.5.0-compat.test.ts
 * @description Opens projects made with the published 1.5.0 package. Ordinary
 * reads leave every project file byte for byte as it was. Setting an expected
 * scale keeps the existing files and what the public reads return. How the
 * fixtures were made, and what they do not cover, is recorded in
 * `test/fixtures/PUBLISHED-1.5.0-PROVENANCE.md`.
 */

import { cp, lstat, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "bun:test";
import { afterEach, beforeEach } from "../config/storage-profile-hooks.js";
import { createWikiCore, initWikiCore } from "../../src/sdk/core.js";
import { createWiki } from "../../src/sdk/wiki.js";
import { diskScaleTransitionSteps, setExpectedScaleWith } from "../../src/scale/transition.js";
import { runSourceCli } from "./source-cli.js";

const fixture = fileURLToPath(new URL("../fixtures/published-1.5.0-project/", import.meta.url));
const baselinePath = fileURLToPath(new URL("../fixtures/published-1.5.0-readout.json", import.meta.url));
const compiledFixture = fileURLToPath(new URL("../fixtures/published-1.5.0-offline-compile/", import.meta.url));
const compiledBaselinePath = fileURLToPath(new URL("../fixtures/published-1.5.0-compiled-readout.json", import.meta.url));
const incumbentPaths = [
  ".llmwiki/embeddings.json", ".llmwiki/schema.json", ".llmwiki/state.json",
  "log.md", "sources/harbor-note.md", "wiki/concepts/harbor-lanterns.md",
];
type Baseline = Record<"pages" | "sources" | "source" | "page" | "status", Record<string, unknown>>;

let root: string;
let baseline: Baseline;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "llmwiki-published-compat-"));
  await cp(fixture, root, { recursive: true });
  baseline = JSON.parse(await readFile(baselinePath, "utf8")) as Baseline;
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** The exact bytes of the fixture's original files, without anything added since. */
async function incumbentBytes(): Promise<Map<string, Buffer>> {
  return new Map(await Promise.all(incumbentPaths.map(async (name) => [name, await readFile(path.join(root, name))] as const)));
}

/** All paths and file bytes, including unexpected additions after a read. */
async function treeBytes(): Promise<Map<string, Buffer | "directory">> {
  const names = (await readdir(root, { recursive: true })).sort();
  return new Map(await Promise.all(names.map(async (name) => {
    const full = path.join(root, name);
    const info = await lstat(full);
    if (!info.isFile() && !info.isDirectory()) throw new Error(`unexpected fixture entry: ${name}`);
    return [name, info.isFile() ? await readFile(full) : "directory"] as const;
  })));
}

/** Existing public read fields must agree with the 1.5.0 SDK's frozen output. */
async function expectLegacyReads(): Promise<void> {
  const wiki = createWiki({ root });
  expect(await wiki.listPages({ includeBody: true })).toMatchObject(baseline.pages);
  expect(await wiki.listSources({ includeBody: true })).toMatchObject(baseline.sources);
  expect(await wiki.getSource("harbor-note.md")).toMatchObject(baseline.source);
  expect(await wiki.getPage({ pageDirectory: "concepts", slug: "harbor-lanterns" })).toMatchObject(baseline.page);
  expect(await wiki.status()).toMatchObject(baseline.status);
}

/** Set the project's expected scale through the real set body, with free space unbounded. */
async function setScale(documents: number) {
  const steps = { ...diskScaleTransitionSteps(root), preflight: { freeBytes: async () => Number.MAX_SAFE_INTEGER } };
  return setExpectedScaleWith(steps, { request: { documents } });
}

/** Every original file must keep its exact bytes after an operation. */
async function expectIncumbentBytes(before: Map<string, Buffer>): Promise<void> {
  expect(await incumbentBytes()).toEqual(before);
}

describe("a published 1.5.0 wiki opened by this version", () => {
  it("opens without an estimate and leaves its entire tree unchanged", async () => {
    const before = await treeBytes();
    const wiki = await initWikiCore({ root });
    expect((await wiki.scale.status()).readiness).toBe("unconfigured");
    await expectLegacyReads();
    expect(await treeBytes()).toEqual(before);
  });

  it("sets a 100-document estimate without moving or rewriting legacy data", async () => {
    const before = await incumbentBytes();
    const wiki = await initWikiCore({ root, expectedScale: { documents: 100 } });
    const report = await wiki.scale.status();
    expect([report.readiness, report.record?.active.architecture]).toEqual(["ready", "local-standard"]);
    expect((await readdir(path.join(root, ".llmwiki"))).sort()).toEqual(["embeddings.json", "scale.json", "schema.json", "state.json"]);
    await expectLegacyReads();
    await expectIncumbentBytes(before);
  });

  it("keeps the published CLI status fields, and status leaves every path and its bytes as they were", async () => {
    const before = await treeBytes();
    const result = await runSourceCli(root, ["status", "--json"], 30_000);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject(baseline.status);
    expect(await treeBytes()).toEqual(before);
  });

  it("opens a fully published-package-generated compile tree, then indexes without rewriting it", async () => {
    await rm(root, { recursive: true });
    await cp(compiledFixture, root, { recursive: true });
    const before = await treeBytes();
    const expected = JSON.parse(await readFile(compiledBaselinePath, "utf8")) as Pick<Baseline, "pages" | "sources" | "status">;
    const wiki = await initWikiCore({ root });
    expect((await wiki.scale.status()).readiness).toBe("unconfigured");
    expect(await wiki.listSources({ includeBody: true })).toMatchObject(expected.sources);
    expect(await wiki.listPages({ includeBody: true })).toMatchObject(expected.pages);
    expect(await wiki.status()).toMatchObject(expected.status);
    expect(await treeBytes()).toEqual(before);
    const report = await setScale(8_000);
    expect([report.readiness, report.record?.active.architecture]).toEqual(["ready", "local-indexed"]);
    const after = await treeBytes();
    for (const [name, bytes] of before) expect(after.get(name), name).toEqual(bytes);
    expect(await wiki.listSources({ includeBody: true })).toMatchObject(expected.sources);
    expect(await wiki.status()).toMatchObject(expected.status);
  });

  it.each([[2_000, "local-large"], [8_000, "local-indexed"]])("prepares for %p documents (%p) and keeps the original files and read results", async (documents, architecture) => {
    const before = await incumbentBytes();
    const report = await setScale(documents);
    expect([report.readiness, report.record?.active.architecture]).toEqual(["ready", architecture]);
    await expectLegacyReads();
    await expectIncumbentBytes(before);
  });

  it.each([null, 100, 2_000, 8_000])("continues ingesting with expected documents %p", async (documents) => {
    const wiki = createWikiCore({ root });
    if (documents !== null) expect((await setScale(documents)).readiness).toBe("ready");
    const kept = incumbentPaths.filter((name) => name !== "log.md");
    const readKept = (): Promise<Buffer[]> => Promise.all(kept.map((name) => readFile(path.join(root, name))));
    const original = await readKept();
    const ingested = await wiki.ingestText({ title: "New Source", text: "A second fictional note about the harbor. ".repeat(6) });
    expect(await wiki.getSource(ingested.filename)).toMatchObject({ title: "New Source" });
    expect(await wiki.getSource("harbor-note.md")).toMatchObject(baseline.source);
    const listed = await wiki.listSources({ includeBody: true });
    expect(listed.sources.map((source) => source.id).sort()).toEqual(["harbor-note.md", ingested.filename].sort());
    expect(await wiki.listPages({ includeBody: true })).toMatchObject(baseline.pages);
    expect(await readKept()).toEqual(original);
  });
});
