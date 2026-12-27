/**
 * @file test/keep-originals-custody.test.ts
 * @description Which files `rm` may delete under `originals/` when an ingest that
 * keeps the original goes wrong. A file is ingest's only once ingest has created
 * it and recorded that; anything another person or program put there stays, even
 * with the same name and bytes.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ingestSource } from "../src/commands/ingest.js";
import { KEPT_RECORD } from "../src/sources/originals-record.js";
import { countOriginals } from "../src/sources/originals.js";
import { deleteSource } from "../src/sources/store.js";
import * as atomicWrites from "../src/utils/atomic-write.js";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";

const roots = managedTempRoots();
const TEXT = "# Harbor survey\n\nThe north pier needs 14 new piles before the spring season.\n";
const NAME = `${createHash("sha256").update(TEXT).digest("hex")}.md`;
let root: string, file: string, kept: string;

beforeEach(async () => {
  root = await roots.create("custody");
  file = path.join(await roots.create("custody-in"), "survey.md");
  kept = path.join(root, "originals/survey.md");
  await writeFile(file, TEXT);
});
afterEach(() => roots.cleanup());

const ingest = (keepOriginal: boolean) => ingestSource(root, file, [], { keepOriginal });

/** The user puts the same file there themselves. */
async function supplyCopy(): Promise<void> {
  await mkdir(kept, { recursive: true });
  await writeFile(path.join(kept, NAME), TEXT);
}

/** Remove the source and check that the supplied file is still there, unchanged. */
async function expectCopySurvivesRemoval(): Promise<void> {
  expect(await countOriginals(root, "survey.md")).toEqual({ copies: 0, others: 1 });
  expect(await deleteSource(root, "survey.md")).toBe(true);
  expect(await readFile(path.join(kept, NAME), "utf-8")).toBe(TEXT);
}

describe("files under originals/ that ingest did not finish making", () => {
  it("leaves a file supplied after ingest failed to write its copy", async () => {
    const write = spyOn(atomicWrites, "atomicWriteNoReplace").mockImplementationOnce(async () => { throw new Error("disk full"); });
    try { await expect(ingest(true)).rejects.toThrow("disk full"); } finally { write.mockRestore(); }
    await supplyCopy();
    await ingest(false);
    await expectCopySurvivesRemoval();
  });

  it("leaves a file that another program created first", async () => {
    const real = atomicWrites.atomicWriteNoReplace;
    const write = spyOn(atomicWrites, "atomicWriteNoReplace").mockImplementationOnce(async (...args) => {
      await supplyCopy();
      return real(...args);
    });
    try { await ingest(true); } finally { write.mockRestore(); }
    await expectCopySurvivesRemoval();
  });

  it("fails the ingest and never deletes the copy when it cannot be recorded", async () => {
    const real = atomicWrites.atomicWrite;
    const write = spyOn(atomicWrites, "atomicWrite").mockImplementation(async (target, ...rest) => {
      if (target.endsWith(KEPT_RECORD)) throw new Error("disk full");
      return real(target, ...rest);
    });
    try { await expect(ingest(true)).rejects.toThrow("disk full"); } finally { write.mockRestore(); }
    expect(await readdir(path.join(root, "sources")).catch(() => [])).toEqual([]);
    await ingest(true);
    await expectCopySurvivesRemoval();
  });
});

describe("a damaged record with no copies beside it", () => {
  it("stops the removal and stays", async () => {
    await ingest(false);
    await mkdir(kept, { recursive: true });
    await writeFile(path.join(kept, KEPT_RECORD), "{");
    await expect(deleteSource(root, "survey.md")).rejects.toThrow(KEPT_RECORD);
    expect(await readFile(path.join(kept, KEPT_RECORD), "utf-8")).toBe("{");
    expect(await readdir(path.join(root, "sources"))).toEqual(["survey.md"]);
  });

  it("is not needed: an empty folder does not stop the removal", async () => {
    await ingest(false);
    await mkdir(kept, { recursive: true });
    expect(await deleteSource(root, "survey.md")).toBe(true);
  });
});
