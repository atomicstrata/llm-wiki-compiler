/**
 * @file test/sources/store-swapped-after-check.test.ts
 * @description A source that is replaced by a link between the check and the read
 * is never read through the link: one source reads as absent, and the listing
 * stops, as it does for any source that vanishes. The swap happens at
 * exactly that point, through the store's own leaves.
 */

import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { diskSourceStoreLeaves, getSourceFrom, listSourcesFrom, type SourceStoreLeaves } from "../../src/sources/store.js";
import { managedTempRoots } from "../fixtures/managed-temp-roots.js";

const roots = managedTempRoots();
let root: string, outside: string;

beforeEach(async () => {
  root = await roots.create("source-swap");
  outside = await roots.create("source-swap-outside");
  await mkdir(path.join(root, "sources/records"), { recursive: true });
  await writeFile(path.join(root, "sources/records/note.md"), "inside");
  await writeFile(path.join(outside, "note.md"), "outside secret");
});
afterEach(() => roots.cleanup());

/** The store's own leaves, with `swap` run once a file has passed the check. */
function swappingLeaves(swap: () => Promise<void>): SourceStoreLeaves {
  const leaves = diskSourceStoreLeaves(root);
  return { ...leaves, regularFile: async (dir, id) => { const real = await leaves.regularFile(dir, id); await swap(); return real; } };
}

async function swapFile(): Promise<void> {
  const file = path.join(root, "sources/records/note.md");
  await rm(file);
  await symlink(path.join(outside, "note.md"), file);
}

async function swapFolder(): Promise<void> {
  await rename(path.join(root, "sources/records"), path.join(root, "sources/moved"));
  await symlink(outside, path.join(root, "sources/records"));
}

for (const [name, swap] of [["the file", swapFile], ["its folder", swapFolder]] as const) {
  it(`does not read through a link that replaced ${name}`, async () => {
    expect(await getSourceFrom(swappingLeaves(swap), "records/note.md")).toBeNull();
  });
}

it("stops the listing instead of reading through the link", async () => {
  const file = path.join(root, "sources/top.md");
  await writeFile(file, "inside");
  expect((await listSourcesFrom(diskSourceStoreLeaves(root))).sources.map(({ id }) => id)).toContain("top.md");
  const swap = async () => { await rm(file); await symlink(path.join(outside, "note.md"), file); };
  await expect(listSourcesFrom(swappingLeaves(swap), { includeBody: true })).rejects.toThrow("was replaced while it was being read");
});
