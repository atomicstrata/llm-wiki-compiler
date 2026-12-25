/**
 * @file src/sources/originals.ts
 * @description Exact copies of ingested local files, kept only when asked
 * (`ingest --keep-original`), so a reader can go back to what was converted.
 *
 * A copy lives at `originals/<source id>/<sha256>.<ext>`, outside `sources/`, so
 * it is never compiled. The saved source names it in its `original` field.
 *
 * - The name is the digest of the bytes, so a changed file gets a new name and
 *   an old reference can never open newer content.
 * - Copies are grouped by source, so earlier versions stay beside the current
 *   one, and removing the source removes exactly what was kept for it.
 *
 * Callers that write or remove hold the project lock.
 */

import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import { AtomicWriteCollisionError, atomicWriteNoReplace } from "../utils/atomic-write.js";
import { fsyncConfinedDirectory, isConfinedDirectory, rmdirConfinedDurable, unlinkConfinedLeafMatching } from "../utils/confined-delete.js";
import { listConfinedDirBounded, type ConfinedDirEntry } from "../utils/confined-dir.js";
import { openConfinedLeaf, readConfinedLeafBuffer } from "../utils/confined-read.js";
import { ORIGINALS_DIR } from "../utils/constants.js";
import { streamConfinedDigest } from "../utils/stream-digest.js";
import { assertSafeSourceId } from "./source-record.js";

/** The names this module writes. Only a file whose contents also match its name counts as a copy. */
const COPY_NAME = /^[0-9a-f]{64}(?:\.[a-z0-9]{1,16})?$/;

/** One file to keep: its bytes and the name they are kept under. */
export interface OriginalFile {
  readonly name: string;
  readonly bytes: Buffer;
}

/** Name a file's bytes by their digest, keeping a plain extension so the copy still opens. */
export function originalFile(bytes: Buffer, sourcePath: string): OriginalFile {
  const extension = path.extname(sourcePath).toLowerCase();
  const digest = createHash("sha256").update(bytes).digest("hex");
  const name = `${digest}${extension}`;
  return { name: COPY_NAME.test(name) ? name : digest, bytes };
}

/** The folder holding a source's copies, relative to the project, with `/` separators. */
export function originalsFolder(id: string): string {
  assertSafeSourceId(id);
  return `${ORIGINALS_DIR}/${id}`;
}

/**
 * Keep one copy for a source. Never replaces a file: a copy already there must
 * hold the same bytes.
 * @throws When the folder leaves the project, or a copy there does not match its name.
 */
export async function keepOriginal(root: string, id: string, original: OriginalFile): Promise<void> {
  const folder = path.join(root, originalsFolder(id));
  const leaf = path.join(folder, original.name);
  try {
    await atomicWriteNoReplace(leaf, original.bytes, { confineRoot: root, exactParent: true });
  } catch (error) {
    if (!(error instanceof AtomicWriteCollisionError)) throw error;
    const read = await readConfinedLeafBuffer(root, leaf, folder, original.bytes.length);
    if (read.kind === "ok" && read.body.equals(original.bytes)) return;
    throw new Error(`${originalsFolder(id)}/${original.name} does not match the file it was kept from. Remove it and ingest the file again.`);
  }
}

/** A kept copy, with a test for whether a file is still the one whose contents were checked. */
interface KeptCopy { readonly name: string; isUnchanged(now: BigIntStats): boolean }

/**
 * Whether a file is still the opened one: same file, size and modification time.
 * The number of links is ignored, because a backup tool may hard-link a copy.
 */
function unchangedSince(checked: BigIntStats): (now: BigIntStats) => boolean {
  return (now) => now.dev === checked.dev && now.ino === checked.ino && now.size === checked.size && now.mtimeNs === checked.mtimeNs;
}

/** What a source's folder holds. */
export interface OriginalsCount {
  /** Copies this module made: files whose contents match their name. */
  readonly copies: number;
  /** Any other files there. They are never removed. */
  readonly others: number;
}

/** Whether `name` is the digest of what the file holds now, and which file that was. @throws When it cannot be read. */
async function checkedCopy(root: string, folder: string, name: string): Promise<KeptCopy | null> {
  const opened = await openConfinedLeaf(root, path.join(folder, name), folder);
  if (opened.kind !== "confirmed") throw new Error(`Cannot read ${path.join(folder, name)}.`);
  try {
    // Taken before the contents are read, so an edit during the read is noticed too.
    const checked = await opened.handle.stat({ bigint: true });
    const read = await streamConfinedDigest(opened, Number.MAX_SAFE_INTEGER);
    return read !== null && name.startsWith(read.digest) ? { name, isUnchanged: unchangedSince(checked) } : null;
  } finally {
    await opened.handle.close();
  }
}

/** The files in a source's folder. A folder in there belongs to a nested source, such as `report.md/part.md`. */
async function filesBeside(root: string, id: string): Promise<ConfinedDirEntry[]> {
  const relative = originalsFolder(id);
  const state = await isConfinedDirectory(root, path.join(root, relative));
  if (state === "absent") return [];
  // No cap: a folder too full to list could never be removed.
  const listing = state === "confined" ? await listConfinedDirBounded(root, relative, Number.MAX_SAFE_INTEGER) : undefined;
  if (listing?.kind !== "ok") throw new Error(`Cannot read the original files in ${relative}. Check that it is a regular folder inside the project.`);
  return listing.entries.filter(({ kind }) => kind !== "directory");
}

/** Every copy kept for a source, and how many other files share its folder. */
async function readFolder(root: string, id: string): Promise<{ kept: KeptCopy[]; others: number }> {
  const files = await filesBeside(root, id);
  const kept: KeptCopy[] = [];
  for (const { name, kind } of files) {
    const copy = kind === "file" && COPY_NAME.test(name) ? await checkedCopy(root, path.join(root, originalsFolder(id)), name) : null;
    if (copy) kept.push(copy);
  }
  return { kept, others: files.length - kept.length };
}

/** Count what is kept for a source. @throws When its folder is a link, leads outside the project or cannot be read. */
export async function countOriginals(root: string, id: string): Promise<OriginalsCount> {
  const { kept, others } = await readFolder(root, id);
  return { copies: kept.length, others };
}

/**
 * Remove every copy kept for a source, then its folder if that leaves it empty.
 * Only the very files whose contents were checked are removed.
 * @throws When a copy could not be removed; it is safe to run again.
 */
export async function removeOriginals(root: string, id: string, beforeRemoveForTest?: () => Promise<void>): Promise<void> {
  const { kept, others } = await readFolder(root, id);
  if (kept.length === 0) return;
  await beforeRemoveForTest?.();
  const folder = path.join(root, originalsFolder(id));
  for (const { name, isUnchanged } of kept) {
    const outcome = await unlinkConfinedLeafMatching(root, path.join(folder, name), folder, isUnchanged);
    if (outcome === "changed") throw new Error(`${originalsFolder(id)}/${name} changed while it was being removed, so it was left in place. Try again.`);
  }
  await fsyncConfinedDirectory(root, folder);
  const left = await listConfinedDirBounded(root, originalsFolder(id), others + 1);
  if (left.kind === "ok" && left.entries.length === 0) await rmdirConfinedDurable(root, folder, path.dirname(folder));
}
