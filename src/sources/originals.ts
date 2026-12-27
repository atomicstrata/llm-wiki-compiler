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
 * - A record beside the copies says which files ingest made (see
 *   `originals-record.ts`). Any other file there is the user's and stays.
 * - Copies are readable only by their owner: the original may have been private.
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
import { MAX_ORIGINAL_BYTES, ORIGINALS_DIR } from "../utils/constants.js";
import { parseFrontmatter } from "../utils/markdown.js";
import { streamConfinedDigest } from "../utils/stream-digest.js";
import { leafPresent } from "../storage/disk-guarded-leaves.js";
import { addKeptName, KEPT_RECORD, PRIVATE_FILE_MODE, readKeptNames, removeKeptRecord } from "./originals-record.js";
import { assertSafeSourceId } from "./source-record.js";

/** The names this module writes. */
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
 * Keep one copy for a source. Never replaces a file: one already there must
 * hold the same bytes, and is not recorded as made by ingest. A copy is recorded
 * only after this call has created it, so a failure can leave a copy that `rm`
 * keeps, but never a record that lets `rm` delete someone else's file.
 * @throws When the folder leaves the project, or a file there does not match its name.
 */
export async function keepOriginal(root: string, id: string, original: OriginalFile): Promise<void> {
  const folder = path.join(root, originalsFolder(id));
  const leaf = path.join(folder, original.name);
  const names = await readKeptNames(root, folder);
  try {
    await atomicWriteNoReplace(leaf, original.bytes, { confineRoot: root, exactParent: true, mode: PRIVATE_FILE_MODE });
  } catch (error) {
    if (!(error instanceof AtomicWriteCollisionError)) throw error;
    const read = await readConfinedLeafBuffer(root, leaf, folder, original.bytes.length);
    if (read.kind === "ok" && read.body.equals(original.bytes)) return;
    throw new Error(`${originalsFolder(id)}/${original.name} does not match the file it was kept from. Remove it and ingest the file again.`);
  }
  if (!names.includes(original.name)) await addKeptName(root, folder, names, original.name);
}

/** The copy a saved source names in its `original` field; undefined when it names none. */
export function originalNameIn(sourceText: unknown): string | undefined {
  if (typeof sourceText !== "string") return undefined;
  const { original } = parseFrontmatter(sourceText).meta;
  return typeof original === "string" && COPY_NAME.test(original) ? original : undefined;
}

/** Whether a copy can be opened inside the project, without checking its contents. */
export async function hasOriginal(root: string, id: string, name: string): Promise<boolean> {
  const folder = path.join(root, originalsFolder(id));
  const opened = await openConfinedLeaf(root, path.join(folder, name), folder);
  if (opened.kind !== "confirmed") return false;
  await opened.handle.close();
  return true;
}

/** Read a copy; null when it cannot be read or its contents no longer match its name. */
export async function readOriginal(root: string, id: string, name: string): Promise<Buffer | null> {
  const folder = path.join(root, originalsFolder(id));
  const read = await readConfinedLeafBuffer(root, path.join(folder, name), folder, MAX_ORIGINAL_BYTES);
  return read.kind === "ok" && originalFile(read.body, name).name === name ? read.body : null;
}

/** A kept copy, with a test for whether a file is still the one whose contents were checked. */
interface KeptCopy { readonly name: string; isUnchanged(now: BigIntStats): boolean }

/**
 * Whether a file is still the opened one: same file, size and times. The change
 * time is included because a program can put the modification time back.
 * The number of links is ignored, because a backup tool may hard-link a copy.
 */
function unchangedSince(checked: BigIntStats): (now: BigIntStats) => boolean {
  return (now) => (["dev", "ino", "size", "mtimeNs", "ctimeNs"] as const).every((field) => now[field] === checked[field]);
}

/** What a source's folder holds. */
export interface OriginalsCount {
  /** Copies ingest made whose contents still match their name. */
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
  return listing.entries.filter(({ name, kind }) => kind !== "directory" && name !== KEPT_RECORD);
}

/** Every copy kept for a source, and how many other files share its folder. */
async function readFolder(root: string, id: string): Promise<{ kept: KeptCopy[]; others: number }> {
  const files = await filesBeside(root, id);
  const folder = path.join(root, originalsFolder(id));
  const made = new Set(await readKeptNames(root, folder));
  const kept: KeptCopy[] = [];
  for (const { name, kind } of files) {
    const copy = kind === "file" && COPY_NAME.test(name) && made.has(name) ? await checkedCopy(root, folder, name) : null;
    if (copy) kept.push(copy);
  }
  return { kept, others: files.length - kept.length };
}

/** Count what is kept for a source. @throws When its folder is a link, leads outside the project or cannot be read. */
export async function countOriginals(root: string, id: string): Promise<OriginalsCount> {
  const { kept, others } = await readFolder(root, id);
  return { copies: kept.length, others };
}

/** Whether ingest recorded copies for a source, so that {@link removeOriginals} has something to remove. */
export async function hasKeptRecord(root: string, id: string): Promise<boolean> {
  return leafPresent(path.join(root, originalsFolder(id)), KEPT_RECORD);
}

/**
 * Remove every copy ingest made for a source, then the record of them, then the
 * folder if that leaves it empty. Only the very files that were checked go.
 * @throws When a copy could not be removed; it is safe to run again.
 */
export async function removeOriginals(root: string, id: string, beforeRemoveForTest?: () => Promise<void>): Promise<void> {
  const { kept, others } = await readFolder(root, id);
  const folder = path.join(root, originalsFolder(id));
  if (!(await hasKeptRecord(root, id))) return;
  await beforeRemoveForTest?.();
  for (const { name, isUnchanged } of kept) {
    const outcome = await unlinkConfinedLeafMatching(root, path.join(folder, name), folder, isUnchanged);
    if (outcome === "changed") throw new Error(`${originalsFolder(id)}/${name} changed while it was being removed, so it was left in place. Try again.`);
  }
  await fsyncConfinedDirectory(root, folder);
  await removeKeptRecord(root, folder);
  const left = await listConfinedDirBounded(root, originalsFolder(id), others + 1);
  if (left.kind === "ok" && left.entries.length === 0) await rmdirConfinedDurable(root, folder, path.dirname(folder));
}
