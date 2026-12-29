/**
 * @file test/preparations/lifecycle-storage-exact-id.test.ts
 * @description Exact physical identity for lifecycle storage accounting. NTFS
 * file ids above 2^53 round when held as Numbers, so two distinct files can
 * share one `dev`/`ino` pair. The exact `physicalId` that the confined open
 * reports must survive capture, deduplication and revalidation; Number fields
 * alone must never decide whether two paths are one inode.
 */

import { link, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { useTempRoot } from "../fixtures/temp-root.js";
import { captureStorageFile } from "../../src/preparations/lifecycle-fs/storage-observation.js";
import { revalidateLifecycleStorage } from "../../src/preparations/lifecycle-fs/revalidate.js";
import type {
  LifecycleRegistryStorageObservation,
  LifecycleStorageCapture,
  LifecycleStorageFileObservation,
} from "../../src/preparations/lifecycle-fs/types.js";
import { projectPreparationLifecycleStorage } from "../../src/preparations/lifecycle-snapshot/storage.js";
import { lifecycleSnapshotFixture } from "./lifecycle-snapshot-fixture.js";
import { lifecycleRegistryRoot } from "./lifecycle-storage-test-helpers.js";

/** Above 2^53 only even integers are exact: the first two round to one Number, the third stays distinct. */
const ROUNDED = [2n ** 53n, 2n ** 53n + 1n, 2n ** 53n + 2n] as const;

/** One synthetic observed file; `Number(id)` is what a rounding reader would keep. */
function observed(name: string, bytes: number, id: bigint): LifecycleStorageFileObservation {
  return { path: name, lexicalPath: `/x/${name}`, parentPath: "/x", bytes, dev: 1, ino: Number(id), physicalId: `1:${id}` };
}

/** Project one registry's files as both registries so only the registry shape matters. */
function project(files: LifecycleStorageFileObservation[]) {
  const registry: LifecycleRegistryStorageObservation = { files, directories: [], complete: true, traversalEntries: files.length };
  return projectPreparationLifecycleStorage({ quarantine: registry, prune: registry }).quarantine;
}

/** An empty capture accumulator. */
function emptyCapture(): LifecycleStorageCapture {
  return { files: [], directories: [], handledPaths: new Set(), traversalEntries: 0, complete: true, exhausted: false };
}

describe("lifecycle storage projection with rounded file ids", () => {
  it("charges distinct exact ids separately although their Numbers collide", () => {
    expect(Number(ROUNDED[0])).toBe(Number(ROUNDED[1]));
    expect(Number(ROUNDED[2])).not.toBe(Number(ROUNDED[0]));
    const files = [observed("x", 1, ROUNDED[2]), observed("x.tmp", 2, ROUNDED[0]), observed("x.writing", 3, ROUNDED[1])];
    expect(project(files)).toEqual({ count: 3, bytes: 6, health: "ok", traversalEntries: 3 });
  });

  it("still charges one exact id once across paths", () => {
    const files = [observed("first", 6, ROUNDED[0]), observed("second", 6, ROUNDED[0])];
    expect(project(files)).toEqual({ count: 2, bytes: 6, health: "ok", traversalEntries: 2 });
  });

  it("still reports one exact id seen with two sizes as unavailable", () => {
    const files = [observed("first", 6, ROUNDED[0]), observed("second", 7, ROUNDED[0])];
    expect(project(files)).toMatchObject({ count: 2, health: "unavailable" });
  });
});

describe("lifecycle storage capture and revalidation keep the exact id", () => {
  const root = useTempRoot();

  /** A real regular file under the quarantine root, captured through the production seam. */
  async function capturedFile(name = "leaf", content = "four") {
    const fixture = await lifecycleSnapshotFixture(root.dir);
    const parent = lifecycleRegistryRoot(fixture.namespace, "quarantine");
    const file = path.join(parent, name);
    await writeFile(file, content);
    const storage = emptyCapture();
    await captureStorageFile(fixture.namespace, file, parent, storage);
    return { fixture, parent, file, storage, captured: storage.files[0]! };
  }

  /** The registry observation revalidation sees, with an empty prune side. */
  function setOf(files: readonly LifecycleStorageFileObservation[]) {
    const quarantine: LifecycleRegistryStorageObservation = { files, directories: [], complete: true, traversalEntries: files.length };
    return { quarantine, prune: { files: [], directories: [], complete: true, traversalEntries: 0 } };
  }

  it("retains the open handle's exact bigint identity", async () => {
    const { file, captured } = await capturedFile();
    const exact = await stat(file, { bigint: true });
    expect(captured.physicalId).toBe(`${exact.dev}:${exact.ino}`);
  });

  it("keeps a captured file current when its exact id is unchanged", async () => {
    const { fixture, captured } = await capturedFile();
    expect((await revalidateLifecycleStorage(fixture.namespace, setOf([captured]))).quarantine.complete).toBe(true);
  });

  it("marks a file unavailable when only its exact id differs", async () => {
    const { fixture, captured } = await capturedFile();
    const rounded = { ...captured, physicalId: `${captured.physicalId}0` };
    expect((await revalidateLifecycleStorage(fixture.namespace, setOf([rounded]))).quarantine.complete).toBe(false);
  });

  it("detects a same-size replacement by a different file", async () => {
    const { fixture, parent, file, captured } = await capturedFile();
    const replacement = path.join(parent, "replacement");
    await writeFile(replacement, "five");
    await rename(replacement, file);
    expect((await revalidateLifecycleStorage(fixture.namespace, setOf([captured]))).quarantine.complete).toBe(false);
  });

  it("keeps a hard link's exact id equal to its sibling's", async () => {
    const { fixture, parent, file, storage, captured } = await capturedFile();
    const alias = path.join(parent, "alias");
    await link(file, alias);
    await captureStorageFile(fixture.namespace, alias, parent, storage);
    expect(captured.physicalId).toMatch(/^\d+:\d+$/);
    expect(storage.files[1]!.physicalId).toBe(captured.physicalId);
  });
});
