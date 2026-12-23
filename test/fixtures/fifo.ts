/**
 * Test fixture: plant a non-regular leaf where a regular file is expected, for regression tests proving a locked
 * write/read path refuses it instead of hanging on it or following it (see `test/workflow-store-confine.test.ts`).
 *
 * POSIX has FIFOs (named pipes), so a real FIFO is planted there. Windows has no `mkfifo`, so the same tests run
 * against the closest native non-regular leaf the platform has: a real owned directory, or, where the code under
 * test walks a tree and would legitimately descend into an ordinary directory, a real NTFS junction to an owned
 * directory (a reparse point, which needs no symlink privilege). Those cases exercise the same fail-closed
 * "not a regular file" refusal and say nothing about Windows FIFO or named-pipe semantics, so the case labels
 * come from {@link NON_REGULAR_LEAF} and {@link WALKED_TREE_LEAF} rather than saying "FIFO" unconditionally.
 *
 * `LLMWIKI_TEST_NONREGULAR_LEAF=directory` selects the Windows route on any host (a junction becomes an ordinary
 * directory symlink there), so it can be exercised where `mkfifo` exists.
 */
import { execFile } from "child_process";
import { mkdir, rm, symlink } from "node:fs/promises";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

/** Whether the directory/junction route replaces the FIFO (Windows, or forced by the environment variable). */
export const USE_DIRECTORY_LEAF = process.platform === "win32" || process.env.LLMWIKI_TEST_NONREGULAR_LEAF === "directory";

/** Accurate label for the leaf {@link makeNonRegularLeaf} plants, for case titles. */
export const NON_REGULAR_LEAF = USE_DIRECTORY_LEAF ? "directory (native non-regular leaf, not a FIFO)" : "FIFO";

/** Accurate label for the leaf {@link makeWalkedTreeLeaf} plants, for case titles. */
export const WALKED_TREE_LEAF = USE_DIRECTORY_LEAF ? "junction to an owned directory (reparse point, not a FIFO)" : "FIFO";

/**
 * Create a FIFO at `fifoPath` via the system `mkfifo`. POSIX-only; callers that must also run on Windows use
 * {@link makeNonRegularLeaf} instead.
 *
 * @param fifoPath - Absolute path the FIFO is created at.
 */
export async function makeFifo(fifoPath: string): Promise<void> {
  await execFileAsync("mkfifo", [fifoPath]);
}

/**
 * Plant a non-regular leaf at `leafPath`: a FIFO on POSIX, an owned directory on Windows. The parent must exist.
 *
 * @returns `true` when a real FIFO was planted (and may need releasing if something opens it), `false` for a directory.
 */
export async function makeNonRegularLeaf(leafPath: string): Promise<boolean> {
  if (USE_DIRECTORY_LEAF) {
    await mkdir(leafPath);
    return false;
  }
  await makeFifo(leafPath);
  return true;
}

/**
 * Plant a leaf for code that walks a tree (an ordinary directory would be descended into, so it cannot stand in
 * for a FIFO): a FIFO on POSIX, a real NTFS junction to the owned directory `ownedTarget` on Windows.
 */
export async function makeWalkedTreeLeaf(leafPath: string, ownedTarget: string): Promise<void> {
  if (!USE_DIRECTORY_LEAF) return makeFifo(leafPath);
  await mkdir(ownedTarget, { recursive: true });
  await symlink(ownedTarget, leafPath, "junction");
}

/** Remove a leaf planted by this fixture, whatever kind it is. */
export async function removeLeaf(leafPath: string): Promise<void> {
  await rm(leafPath, { recursive: true, force: true });
}
