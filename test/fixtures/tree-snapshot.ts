/**
 * @file test/fixtures/tree-snapshot.ts
 * @description A byte-level snapshot of a project tree for "wrote nothing"
 * assertions: every directory, every file's SHA-256 and every link's target,
 * by project-relative path. Two snapshots are equal exactly when no entry was
 * created, removed, retargeted or rewritten (modification times are not
 * compared: a read never changes bytes, and equal bytes are what matters).
 * {@link expectTreeUnchanged} wraps a piece of work in that assertion.
 */

import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { expect } from "bun:test";

/** Every entry under `root`, except those `skip` names (relative POSIX paths). */
export async function snapshotTree(root: string, skip: (rel: string) => boolean = () => false): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  const visit = async (rel: string): Promise<void> => {
    for (const name of (await readdir(path.join(root, rel))).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      if (skip(child)) continue;
      const full = path.join(root, child);
      const stat = await lstat(full);
      if (stat.isSymbolicLink()) entries[child] = `link:${await readlink(full)}`;
      else if (stat.isDirectory()) { entries[child] = "dir"; await visit(child); }
      else entries[child] = createHash("sha256").update(await readFile(full)).digest("hex");
    }
  };
  await visit("");
  return entries;
}

/** Run `work`, expecting it to leave every entry under `root` (except those `skip` names) byte-identical; returns its result. */
export async function expectTreeUnchanged<T>(root: string, work: () => Promise<T>, skip?: (rel: string) => boolean): Promise<T> {
  const before = await snapshotTree(root, skip);
  const result = await work();
  expect(await snapshotTree(root, skip)).toEqual(before);
  return result;
}
