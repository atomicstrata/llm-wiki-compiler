/**
 * Leaf-only no-follow opening for reads and append-only stores.
 * Every open adds O_NONBLOCK and returns only a handle to a regular file, so a
 * FIFO or other special file planted at a leaf is refused instead of blocking. Without O_NOFOLLOW,
 * bind a regular leaf's pre-open identity to its handle and post-open lstat
 * before returning that handle. Missing append targets use exclusive creation;
 * opening must never truncate or write before verification. Parent confinement
 * remains the caller's responsibility. Portable-branch tests are not proof of
 * native Windows filesystem behavior.
 */
import { constants, type BigIntStats, type Stats } from "node:fs";
import { randomBytes } from "node:crypto";
import { link, open, unlink } from "fs/promises";
import { lstat } from "./fs-metadata.js";
import type { FileHandle } from "node:fs/promises";

/** Human-readable refusal reasons; callers surface these messages directly. */
const REFUSAL_DETAIL = {
  "symlink": "symlink",
  "not-regular": "not a regular file (a FIFO, device, directory or socket)",
  "identity": "identity",
} as const;

/** A leaf-policy rejection, distinct from an ordinary filesystem I/O failure. */
export class NoFollowOpenError extends Error {
  readonly code: string;
  constructor(readonly reason: "symlink" | "not-regular" | "identity") {
    super(`No-follow open refused: ${REFUSAL_DETAIL[reason]}`);
    this.name = "NoFollowOpenError";
    this.code = reason === "symlink" ? "ELOOP" : "ENOFOLLOW";
  }
}

/** Reject links, special files and volumes without a usable file identity. */
function requireRegular(st: BigIntStats): void {
  if (st.isSymbolicLink()) throw new NoFollowOpenError("symlink");
  if (!st.isFile()) throw new NoFollowOpenError("not-regular");
  if (st.ino === 0n) throw new NoFollowOpenError("identity");
}

/** Compare full-width file ids rather than potentially rounded JS numbers. */
function requireIdentity(left: BigIntStats, right: BigIntStats): void {
  if (left.dev !== right.dev || left.ino !== right.ino) throw new NoFollowOpenError("identity");
}

/** Read a leaf identity without following it; only actual absence permits creation. */
async function inspectLeaf(file: string): Promise<BigIntStats | null> {
  try {
    const st = await lstat(file, { bigint: true });
    requireRegular(st);
    return st;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Verify before returning any readable/writable handle; close on every failure. */
async function bindHandle(file: string, handle: FileHandle, before: BigIntStats | null): Promise<FileHandle> {
  try {
    const opened = await handle.stat({ bigint: true });
    requireRegular(opened);
    if (before !== null) requireIdentity(before, opened);
    const after = await inspectLeaf(file);
    if (after === null) throw new NoFollowOpenError("identity");
    requireIdentity(opened, after);
    return handle;
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
}

/** Bound a portable open, retrying one exclusive-create collision without clobbering. */
async function openPortable(file: string, flags: number, mode: number | undefined, canRetry: boolean): Promise<FileHandle> {
  const before = await inspectLeaf(file);
  if (before === null && flags & constants.O_CREAT) return createPortableLeaf(file, flags, mode, canRetry);
  let handle: FileHandle;
  try {
    handle = await open(file, flags & ~(constants.O_CREAT | constants.O_EXCL), mode);
  } catch (err) {
    if (before !== null && (err as NodeJS.ErrnoException).code === "ENOENT") throw new NoFollowOpenError("identity");
    throw err;
  }
  return bindHandle(file, handle, before);
}

/** The reserved random suffix of the sibling a portable creation is first published from. */
const SIBLING_SUFFIX = ".new";
const SIBLING_NAME_BYTES = 8;

/**
 * Create a missing leaf WITHOUT ever opening the requested pathname for creation.
 *
 * On Windows an exclusive create of a name that a racing actor has just turned into a dangling junction follows
 * it and creates the junction's target, outside the directory. So the leaf is never created by name: a fresh
 * regular file is created exclusively under a random sibling name, published at the requested name by a
 * no-overwrite hard link (`link` never follows or replaces what is at the destination: a link, junction or file
 * there makes it fail EEXIST), the sibling name is removed, and the leaf is then reopened WITHOUT create and
 * bound by identity to the exact file that was created. Mode and ownership are those of the sibling's inode.
 * A volume without hard links fails closed rather than falling back to creating by name.
 */
async function createPortableLeaf(file: string, flags: number, mode: number | undefined, canRetry: boolean): Promise<FileHandle> {
  const sibling = `${file}.${randomBytes(SIBLING_NAME_BYTES).toString("hex")}${SIBLING_SUFFIX}`;
  const created = await open(sibling, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode);
  let identityOfCreated: BigIntStats;
  try {
    identityOfCreated = await created.stat({ bigint: true });
    requireRegular(identityOfCreated);
    requireIdentity(identityOfCreated, await requireLeaf(sibling));
    await link(sibling, file);
  } catch (err) {
    await created.close().catch(() => {});
    await unlink(sibling).catch(() => {});
    if ((err as NodeJS.ErrnoException).code === "EEXIST" && canRetry) return openPortable(file, flags, mode, false);
    throw err;
  }
  // The leaf now exists under the requested name. A failure to remove the sibling or close the creation handle is
  // a real fault and surfaces; the handle is closed in every case.
  try {
    await unlink(sibling);
  } finally {
    await created.close();
  }
  const handle = await open(file, flags & ~(constants.O_CREAT | constants.O_EXCL), mode);
  return bindHandle(file, handle, identityOfCreated);
}

/** The regular leaf now at `file`, or an identity refusal when it is gone. */
async function requireLeaf(file: string): Promise<BigIntStats> {
  const leaf = await inspectLeaf(file);
  if (leaf === null) throw new NoFollowOpenError("identity");
  return leaf;
}

/**
 * Open an internal read/append leaf with the caller's flags plus O_NONBLOCK, or a
 * verified portable fallback, and return it only if it is a regular file. The caller owns and closes the returned handle. Unsupported
 * write modes are refused before opening so verification cannot follow damage.
 */
export async function openFileNoFollow(file: string, flags: number, mode?: number): Promise<FileHandle> {
  return (await openRegularNoFollow(file, flags, mode)).handle;
}

/** {@link openFileNoFollow}, also returning the handle's `fstat` that proved it a regular file. */
export async function openRegularNoFollow(file: string, flags: number, mode?: number): Promise<{ handle: FileHandle; stat: Stats }> {
  const nonBlocking = nonBlockingFlags(flags);
  if (constants.O_NOFOLLOW) return requireRegularHandle(await open(file, nonBlocking, mode));
  return requireRegularHandle(await openPortable(file, portableFlags(flags, nonBlocking), mode, true));
}

function nonBlockingFlags(flags: number): number {
  return flags | (constants.O_NONBLOCK ?? 0);
}

function portableFlags(flags: number, nonBlocking: number): number {
  const writes = flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT);
  if ((flags & constants.O_TRUNC) || (flags & constants.O_RDWR) || (writes && !(flags & constants.O_APPEND))) {
    throw new Error("Portable no-follow opening supports only reads and append-only writes");
  }
  return nonBlocking;
}

/** What a capped text read of an already-open leaf found: over the cap (its size, never read), or its text. */
type OpenedCappedText = { kind: "oversize"; size: number } | { kind: "text"; text: string };

/**
 * THE POST-OPEN TAIL of a capped text read, for a handle its caller has ALREADY
 * opened under that caller's own policy. It TAKES OWNERSHIP of `handle`: the
 * caller must not use or close it afterwards. This opens nothing, confines
 * nothing and maps no error; what a failed open means stays with each caller.
 *
 * Order: `stat` the HANDLE, compare its size with `maxBytes`, and read the
 * whole leaf as text only when it is within the cap (Node's own lenient
 * `"utf-8"` decoding). An over-cap leaf is `oversize` with its size and is
 * NEVER read. A failed `stat` or a failed read REJECTS with the raw error.
 * `close` runs in `finally`, exactly once, and a failing `close` rejects too,
 * replacing a result or an earlier rejection.
 */
export async function readOpenedTextWithinCap(handle: FileHandle, maxBytes: number): Promise<OpenedCappedText> {
  try {
    const size = (await handle.stat()).size;
    if (size > maxBytes) return { kind: "oversize", size };
    return { kind: "text", text: await handle.readFile("utf-8") };
  } finally {
    await handle.close();
  }
}

/** Close and refuse a handle to anything but a regular file (a FIFO, device, directory or socket). */
async function requireRegularHandle(handle: FileHandle): Promise<{ handle: FileHandle; stat: Stats }> {
  try {
    const stat = await handle.stat();
    if (stat.isFile()) return { handle, stat };
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
  await handle.close().catch(() => {});
  throw new NoFollowOpenError("not-regular");
}
