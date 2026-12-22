/**
 * @file Internal strict-durability support for atomic writes.
 * @description Captures and continuously verifies directory identities while
 * durable atomic publication syncs the leaf directory through a confined
 * project root. This module deliberately exposes only implementation-level
 * helpers used by `atomic-write.ts`; package consumers continue to use that
 * module's established public surface.
 */

import { open, type FileHandle } from "fs/promises";
import { lstat, realpath } from "./fs-metadata.js";
import { constants as fsConstants, type Stats } from "node:fs";
import path from "path";
import { isInsideDir } from "./path-confine.js";
import type { DirectoryIdentity, DirectorySyncScope } from "./directory-sync-scope.js";

/** Refuse to follow a directory leaf while obtaining its sync handle. */
const DIRECTORY_OPEN_FLAGS = fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW;

/** Typed refusal: strict durability cannot be provided on this platform or volume. */
export class AtomicWriteStrictDurabilityUnsupportedError extends Error {
  constructor(cause?: unknown) {
    super("strict atomic write durability is unsupported here (no no-follow directory handles and no probed directory sync)",
      cause === undefined ? undefined : { cause });
    this.name = "AtomicWriteStrictDurabilityUnsupportedError";
  }
}

/** Whether the kernel can open a directory without following a link (POSIX): the strict, race-free binding. */
function hasNoFollowDirectoryHandles(): boolean {
  return Boolean(fsConstants.O_NOFOLLOW) && Boolean(fsConstants.O_DIRECTORY);
}

/**
 * Whether directories are bound portably instead: Windows exposes neither flag, but a directory opened
 * read-write (no create, no truncate) can be synced, and its exact identity is checked around every use.
 */
export function usesPortableDirectoryBinding(): boolean {
  return !hasNoFollowDirectoryHandles() && process.platform === "win32";
}

/**
 * Refuse a strict write BEFORE any filesystem effect on a platform with no strict mechanism at all (no no-follow
 * flags and not Windows). Windows needs a directory to probe, which only exists after confinement; that is
 * {@link assertStrictDirectorySyncPossible}, run from the parent preparation.
 */
export function assertStrictDurabilityPlatform(): void {
  if (!hasNoFollowDirectoryHandles() && !usesPortableDirectoryBinding()) throw new AtomicWriteStrictDurabilityUnsupportedError();
}

/**
 * Prove, before the write creates anything, that the directory this write will use can be synced strictly. POSIX
 * has the no-follow flags. Windows is PROBED in the write's own nearest existing ancestor: it must be a real
 * (non-link) directory, which the caller has already confined under its root, and it is opened read-write,
 * identity-checked by exact bigint ids and synced. The probe creates, truncates and changes nothing, and its
 * verdict is never remembered: a failure here (for example a transient error or this directory's ACL) says
 * nothing about another write, and a success says nothing about another directory.
 *
 * @param dir - The destination's parent directory (it may not exist yet).
 */
export async function assertStrictDirectorySyncPossible(dir: string): Promise<void> {
  if (hasNoFollowDirectoryHandles()) return;
  assertStrictDurabilityPlatform();
  const ancestor = await nearestExistingDirectory(path.resolve(dir));
  try {
    const before = await lstat(ancestor, { bigint: true });
    if (before.isSymbolicLink() || !before.isDirectory()) throw new Error(`refusing to probe a redirected directory: ${ancestor}`);
    await syncPortableDirectory(ancestor, { dev: before.dev, ino: before.ino });
  } catch (cause) {
    throw probeFailure(cause);
  }
}

/**
 * Classify a failed probe. A permission denial on opening the directory (EACCES or EPERM from `open`) is a REAL
 * access fault on this directory, not a missing capability: it is rethrown as itself so it is never reported as
 * "unsupported", and the write still fails closed. Anything else (a sync refused, no read-write directory open)
 * means no strict mechanism here and keeps the typed unsupported error with its cause.
 */
function probeFailure(cause: unknown): Error {
  const error = cause as NodeJS.ErrnoException;
  const denied = error?.syscall === "open" && (error.code === "EACCES" || error.code === "EPERM");
  return denied ? error : new AtomicWriteStrictDurabilityUnsupportedError(cause);
}

/** The nearest existing ancestor of `start` (itself when it exists). */
async function nearestExistingDirectory(start: string): Promise<string> {
  let current = start;
  for (;;) {
    try {
      await lstat(current);
      return current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new AtomicWriteStrictDurabilityUnsupportedError(error);
    }
    const parent = path.dirname(current);
    if (parent === current) throw new AtomicWriteStrictDurabilityUnsupportedError(new Error("no existing ancestor to probe"));
    current = parent;
  }
}

/**
 * Open `directory` read-write (never creating or truncating), prove the pathname, the handle and the pathname
 * again all name `expected` by exact bigint device and file id (and, when given, its canonical path), sync it,
 * and prove the pathname still does afterwards. The pathname is checked BEFORE it is opened, so a replaced or
 * redirected directory is never opened writable.
 */
export async function syncPortableDirectory(directory: string, expected: ExactIdentity, realDir?: string): Promise<Stats> {
  if (expected.ino === 0n) throw new Error(noFileIdMessage(directory));
  await assertPortablePath(directory, expected, realDir);
  const handle = await open(directory, fsConstants.O_RDWR);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isDirectory() || opened.dev !== expected.dev || opened.ino !== expected.ino) {
      throw new Error(`directory changed before sync: ${directory}`);
    }
    await assertPortablePath(directory, expected, realDir);
    const beforeSync = await handle.stat();
    await handle.sync();
    await assertPortablePath(directory, expected, realDir);
    return beforeSync;
  } finally {
    await handle.close();
  }
}

/** A volume that reports file id 0 has no identity to bind: two different files would compare equal. */
function noFileIdMessage(target: string): string {
  return `refusing to bind a path whose volume reports no file id: ${target}`;
}

/** The pathname is a real (non-link) directory with the exact identity, and its canonical path is unchanged. */
async function assertPortablePath(directory: string, expected: ExactIdentity, realDir?: string): Promise<void> {
  const current = await lstat(directory, { bigint: true });
  if (current.isSymbolicLink() || !current.isDirectory() || current.dev !== expected.dev || current.ino !== expected.ino
    || (realDir !== undefined && await realpath(directory) !== realDir)) {
    throw new Error(`directory changed while syncing: ${directory}`);
  }
}

/** Exact (bigint) device and file id: numeric `stat` ids can round 64-bit NTFS file ids. */
export interface ExactIdentity {
  dev: bigint;
  ino: bigint;
}

/**
 * Open a regular file for syncing without following links. POSIX keeps its read-only no-follow open. Windows
 * cannot sync a read-only handle (EPERM), so it opens read-write (no create, no truncate) after proving the
 * pathname is a real file, then proves the handle names the same exact file before the caller reads or syncs it;
 * callers recheck the pathname after every step as before.
 */
export async function openLeafForSync(file: string): Promise<FileHandle> {
  if (!usesPortableDirectoryBinding()) return open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  const before = await lstat(file, { bigint: true });
  if (before.isSymbolicLink() || !before.isFile()) throw new Error(`refusing to sync a redirected or special file: ${file}`);
  if (before.ino === 0n) throw new Error(noFileIdMessage(file));
  const handle = await open(file, fsConstants.O_RDWR);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error(`file changed before sync: ${file}`);
    return handle;
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

/** Identity of the confined write parent captured before a temp is created. */
export interface ParentBinding {
  dir: string;
  lexicalRoot: string;
  realRoot: string;
  realDir: string;
  dev: number;
  ino: number;
  /** Exact bigint identity, captured where numeric ids can round (Windows); rechecked with the numeric one. */
  exact?: ExactIdentity;
}

interface DirectoryBinding {
  dir: string;
  realDir: string;
  dev: number;
  ino: number;
  exact?: ExactIdentity;
  parentBound: boolean;
}

/** Test-only observation or failure seam before a strict directory fsync. */
export type BeforeDirectorySync = (dir: string) => Promise<void>;

/** Strictly fsync one existing directory for durable non-file metadata changes. */
export async function fsyncDirectory(dir: string): Promise<void> {
  await fsyncBoundDirectory(await captureDirectoryBinding(dir));
}

/**
 * Persist the leaf parent's directory entry, then every ancestor entry up to the
 * project root, and confirm the write parent is still the bound directory.
 *
 * With a {@link DirectorySyncScope} (opt-in, one locked batch), ancestors whose
 * freshly validated identity chain was already anchored in the scope are not
 * re-synced; see {@link fsyncDirectoryChainScoped}. Without one, every
 * directory on the chain is synced exactly as before.
 *
 * `checkParent: false` is for a caller whose very next step checks the write
 * parent itself (`assertCurrentParent`, directly or as the first step of
 * `assertPublishedDestination`, `assertSettledDestination` or
 * `removeCommittedTemp`), so the unscoped walk leaves out its own final check.
 */
export async function fsyncDirectoryChain(
  dir: string,
  parent?: ParentBinding,
  beforeSync?: BeforeDirectorySync,
  scope?: DirectorySyncScope,
  checkParent = true,
): Promise<void> {
  if (scope !== undefined) {
    await fsyncDirectoryChainScoped(dir, requireScopedParent(parent, scope), beforeSync, scope);
    return;
  }
  await syncChain(dir, parent, beforeSync, checkParent);
}

async function syncChain(
  dir: string,
  parent: ParentBinding | undefined,
  beforeSync: BeforeDirectorySync | undefined,
  checkLast: boolean,
): Promise<void> {
  const [leaf, ...ancestors] = lexicalChain(dir, parent?.lexicalRoot ?? dir);
  await beforeSync?.(leaf);
  await fsyncBoundDirectory(await chainStart(leaf, parent));
  for (const ancestor of ancestors) {
    await recheckWriteParent(parent);
    await beforeSync?.(ancestor);
    await fsyncBoundDirectory(await captureDirectoryBinding(canonicalSyncPath(ancestor, parent)));
  }
  if (checkLast) await recheckWriteParent(parent);
}

async function chainStart(current: string, parent: ParentBinding | undefined): Promise<DirectoryBinding> {
  const canonical = canonicalSyncPath(current, parent);
  if (parent === undefined || path.resolve(parent.dir) !== current || canonical !== parent.realDir) {
    return captureDirectoryBinding(canonical);
  }
  return { dir: canonical, realDir: parent.realDir, dev: parent.dev, ino: parent.ino, exact: parent.exact, parentBound: true };
}

/** Verify the current parent directory is still the captured confined directory. */
export async function assertCurrentParent(binding: ParentBinding): Promise<void> {
  const stat = await lstat(binding.dir);
  if (stat.isSymbolicLink()) throw new Error(`refusing to write through a symlinked directory: ${binding.dir}`);
  const realDir = await realpath(binding.dir);
  if (realDir !== binding.realDir || !isInsideDir(realDir, binding.realRoot)) {
    throw new Error(`write directory changed or escapes project root: ${binding.dir}`);
  }
  if (stat.dev !== binding.dev || stat.ino !== binding.ino) {
    throw new Error(`write directory changed while writing: ${binding.dir}`);
  }
  if (binding.exact !== undefined) await assertExactIdentity(binding.dir, binding.exact, "write directory changed while writing");
}

/** Recheck a pathname against an exact bigint identity: a real directory, never a link. */
async function assertExactIdentity(dir: string, exact: ExactIdentity, message: string): Promise<void> {
  const current = await lstat(dir, { bigint: true });
  if (current.isSymbolicLink() || !current.isDirectory() || current.dev !== exact.dev || current.ino !== exact.ino) {
    throw new Error(`${message}: ${dir}`);
  }
}

/** The exact identity of a directory where numeric ids can round (Windows); undefined elsewhere. */
export async function captureExactIdentity(dir: string): Promise<ExactIdentity | undefined> {
  if (!usesPortableDirectoryBinding()) return undefined;
  const stat = await lstat(dir, { bigint: true });
  return { dev: stat.dev, ino: stat.ino };
}

/** Sync one chain entry while the write parent remains continuously bound; returns the synced identity. */
async function fsyncDirectoryChainEntry(
  current: string,
  displayPath: string,
  parent?: ParentBinding,
  beforeSync?: BeforeDirectorySync,
): Promise<DirectoryIdentity> {
  await recheckWriteParent(parent);
  const binding = await captureDirectoryBinding(current);
  await recheckWriteParent(parent);
  await beforeSync?.(displayPath);
  await fsyncBoundDirectory(binding);
  await recheckWriteParent(parent);
  return { realDir: binding.realDir, dev: binding.dev, ino: binding.ino, ...exactKey(binding.exact) };
}

/** The scope-key form of an exact identity (empty where none was captured). */
function exactKey(exact: ExactIdentity | undefined): { exact?: string } {
  return exact === undefined ? {} : { exact: `${exact.dev}:${exact.ino}` };
}

/** A scope is only usable for a confined write bound to the scope's own root (fails closed otherwise). */
export function requireScopedParent(parent: ParentBinding | undefined, scope: DirectorySyncScope): ParentBinding {
  if (parent === undefined) throw new Error("a directory sync scope requires a confined write parent");
  scope.assertUsableFor(parent.realRoot);
  return parent;
}

/** Lexical directories from `dir` up to and including the bound root. */
function lexicalChain(dir: string, root: string): string[] {
  const boundary = path.resolve(root);
  const chain = [path.resolve(dir)];
  for (;;) {
    const current = chain[chain.length - 1];
    if (current === boundary) return chain;
    const ancestor = nextDirectoryInChain(current, boundary);
    if (ancestor === null) return chain;
    chain.push(ancestor);
  }
}

/**
 * Scoped chain walk. The leaf parent is ALWAYS synced. Before syncing each
 * ancestor, the chain from the directory just synced up to the root is freshly
 * observed (canonical path, dev, inode of every member, with the write parent
 * rechecked around the observation); when that whole chain is anchored in the
 * scope, every entry above is already durable and the walk stops. Any mismatch
 * or unobservable member falls through to the ordinary sync of that ancestor
 * (whose own binding checks fail closed). A completed walk anchors its chain;
 * a failed sync throws before anything is anchored.
 */
async function fsyncDirectoryChainScoped(
  dir: string,
  parent: ParentBinding,
  beforeSync: BeforeDirectorySync | undefined,
  scope: DirectorySyncScope,
): Promise<void> {
  const chain = lexicalChain(dir, parent.lexicalRoot);
  const synced: DirectoryIdentity[] = [];
  for (let i = 0; i < chain.length; i++) {
    if (i > 0) {
      const suffix = await observeAnchoredSuffix(chain.slice(i - 1), parent, scope);
      if (suffix !== null) {
        scope.anchor([...synced.slice(0, -1), ...suffix]);
        return;
      }
    }
    synced.push(await fsyncDirectoryChainEntry(canonicalSyncPath(chain[i], parent), chain[i], parent, beforeSync));
  }
  scope.anchor(synced);
}

/** Freshly observe a lexical chain; return it when anchored in the scope, else null. */
async function observeAnchoredSuffix(
  lexical: string[],
  parent: ParentBinding,
  scope: DirectorySyncScope,
): Promise<DirectoryIdentity[] | null> {
  await recheckWriteParent(parent);
  const observed: DirectoryIdentity[] = [];
  for (const dir of lexical) {
    const identity = await observeDirectory(canonicalSyncPath(dir, parent));
    if (identity === null) return null;
    observed.push(identity);
  }
  await recheckWriteParent(parent);
  return scope.isAnchored(observed) ? observed : null;
}

/** Current identity of a real (non-symlink) directory at its canonical path, or null. */
async function observeDirectory(canonical: string): Promise<DirectoryIdentity | null> {
  try {
    const stat = await lstat(canonical);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    const exact = await captureExactIdentity(canonical);
    const realDir = await realpath(canonical);
    return realDir === canonical ? { realDir, dev: stat.dev, ino: stat.ino, ...exactKey(exact) } : null;
  } catch {
    return null; // unobservable: never a reason to skip a sync
  }
}

/** Map a lexical project directory onto the already-bound canonical root. */
function canonicalSyncPath(current: string, parent?: ParentBinding): string {
  if (parent === undefined) return current;
  return path.join(parent.realRoot, path.relative(parent.lexicalRoot, current));
}

/** Recheck a confined write parent when strict publication captured one. */
async function recheckWriteParent(parent?: ParentBinding): Promise<void> {
  if (parent !== undefined) await assertCurrentParent(parent);
}

/** Return the next containing directory without crossing the sync boundary. */
function nextDirectoryInChain(current: string, boundary: string): string | null {
  const ancestor = path.dirname(current);
  return ancestor !== current && isInsideDir(ancestor, boundary) ? ancestor : null;
}

async function captureDirectoryBinding(dir: string, known?: Stats): Promise<DirectoryBinding> {
  const resolved = path.resolve(dir);
  const stat = known ?? await lstat(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`refusing to sync a redirected directory: ${resolved}`);
  }
  return { dir: resolved, realDir: await realpath(resolved), dev: stat.dev, ino: stat.ino, exact: await captureExactIdentity(resolved), parentBound: false };
}

/** Sync the bound directory; returns its `fstat`, taken before the sync. */
async function fsyncBoundDirectory(binding: DirectoryBinding): Promise<Stats> {
  if (usesPortableDirectoryBinding()) return fsyncPortableBoundDirectory(binding);
  const handle = await open(binding.dir, DIRECTORY_OPEN_FLAGS);
  try {
    const opened = await handle.stat();
    if (!opened.isDirectory() || opened.dev !== binding.dev || opened.ino !== binding.ino) {
      throw new Error(`directory changed before sync: ${binding.dir}`);
    }
    await handle.sync();
    if (!binding.parentBound) await assertDirectoryBinding(binding);
    return opened;
  } finally {
    await handle.close();
  }
}

/**
 * Windows: sync through {@link syncPortableDirectory} against the EXACT bigint identity captured when the
 * directory was bound (numeric ids may round 64-bit NTFS file ids); it checks the pathname before opening, the
 * handle, and the pathname before and after the sync, so a replaced directory is never opened writable or synced.
 */
async function fsyncPortableBoundDirectory(binding: DirectoryBinding): Promise<Stats> {
  // The exact id was captured when the directory was bound; it is never rebuilt from the rounded numeric one.
  if (binding.exact === undefined) throw new Error(`directory has no exact identity to sync: ${binding.dir}`);
  return syncPortableDirectory(binding.dir, binding.exact, binding.realDir);
}

/** Recheck that a directory pathname still names its captured inode. */
async function assertDirectoryBinding(binding: DirectoryBinding): Promise<void> {
  const stat = await lstat(binding.dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      stat.dev !== binding.dev || stat.ino !== binding.ino ||
      await realpath(binding.dir) !== binding.realDir) {
    throw new Error(`directory changed while syncing: ${binding.dir}`);
  }
}
