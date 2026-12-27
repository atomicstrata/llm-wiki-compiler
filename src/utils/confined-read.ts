/**
 * Handle-bound confined page read.
 *
 * `readConfinedPage` reads a page file ONLY when it can prove the bytes it
 * returns belong to the exact file at a captured realpath inside a trusted
 * directory. A naive check-then-open is TOCTOU-racy: `O_NOFOLLOW` only guards
 * the FINAL path component, so a PARENT directory swapped between a realpath
 * check and the `open` is silently followed. We defeat that by binding to the
 * OPENED HANDLE: after opening, we `fstat` the handle to capture its
 * `{dev, ino}` identity, then re-resolve and `stat` the expected path and
 * require BOTH that it still sits inside the trusted dir AND that its
 * `{dev, ino}` equals the opened handle's. This binds the OPENED FILE — not the
 * path — so "swap a parent before open, swap it back before the post-check"
 * yields an inode mismatch and fails closed.
 *
 * All read bytes come from the handle (`handle.readFile`); the path is never
 * re-opened. Any mismatch or error returns `null` (fail closed). This is the
 * read-side egress guard complementing the directory/leaf confinement in
 * {@link ../wiki/collect.ts} and {@link ./jsonl-store.ts}.
 * Platforms without the native flag use {@link openFileNoFollow}'s regular-leaf
 * identity checks; the FIFO non-blocking guarantee below is native-POSIX-only.
 */

import { constants as fsConstants, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { stat, realpath, lstat } from "./fs-metadata.js";
import { NoFollowOpenError, openRegularNoFollow } from "./no-follow-open.js";
import path from "path";
import { safeRealpath, isInsideDir, type StrictIoOptions } from "./path-confine.js";

/**
 * The discriminated outcome of {@link readCappedNoFollow}, distinguishing the
 * three cases a fail-closed private-leaf read must NOT conflate: a genuinely
 * ABSENT leaf (a clean state, not a fault), an UNAVAILABLE one (a symlinked leaf
 * `ELOOP`, a non-regular file/FIFO, or one over the byte cap — exists-but-
 * untrusted), and an OK regular in-cap leaf with its bytes.
 */
export type CappedLeafRead =
  | { kind: "absent" }
  | { kind: "unavailable" }
  | { kind: "ok"; body: string };

/** An opened, `fstat`-verified regular-file handle within `maxBytes`, or the absent/unavailable outcome that stopped short of one. */
type OpenedCappedHandle = { kind: "absent" } | { kind: "unavailable" } | { kind: "ok"; handle: FileHandle };

/**
 * Open a leaf with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` and `fstat` the HANDLE
 * requiring a REGULAR file within `maxBytes` — the shared open/verify core behind
 * both {@link readCappedNoFollow} (string) and {@link readCappedNoFollowBuffer}
 * (raw bytes), so the two stay ONE implementation rather than a copy-pasted pair.
 * On success the handle is returned STILL OPEN for the caller to read from and
 * close; on `absent`/`unavailable` the handle (if any) is already closed.
 *
 * `O_NONBLOCK` is load-bearing: `O_NOFOLLOW` rejects a symlinked leaf but does NOT
 * stop `open()` from BLOCKING FOREVER on a planted FIFO/named pipe, a local DoS.
 * With `O_NONBLOCK` the open returns immediately and the `isFile()` gate then
 * rejects any non-regular leaf BEFORE any read.
 *
 * @param filePath - The leaf path (under an already-confined private dir).
 * @param maxBytes - The inclusive byte ceiling; a larger leaf is `unavailable`.
 */
async function openCappedNoFollow(filePath: string, maxBytes: number): Promise<OpenedCappedHandle> {
  let opened: Awaited<ReturnType<typeof openRegularNoFollow>>;
  try {
    opened = await openRegularNoFollow(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (err) {
    return { kind: classifyLeafOpenError(err) };
  }
  if (opened.stat.size <= maxBytes) return { kind: "ok", handle: opened.handle };
  return closeReturning(opened.handle, { kind: "unavailable" });
}

/**
 * Open a `.llmwiki` private-dir LEAF via {@link readCappedNoFollowBuffer} and
 * decode its bytes as UTF-8 text (Node's lenient decoding) — returning a discriminated {@link CappedLeafRead} so the
 * caller can tell ABSENT (`open` ENOENT) apart from UNAVAILABLE (symlinked leaf,
 * non-regular, or oversize). The byte cap is checked on the HANDLE (`fstat`)
 * before reading, so an oversize leaf is never slurped. SHARED by the workflow
 * run store and the local-config reader so the discipline lives once.
 *
 * @param filePath - The leaf path (under an already-confined private dir).
 * @param maxBytes - The inclusive byte ceiling; a larger leaf is `unavailable`.
 * @returns The discriminated read outcome.
 */
export async function readCappedNoFollow(filePath: string, maxBytes: number): Promise<CappedLeafRead> {
  const read = await readCappedNoFollowBuffer(filePath, maxBytes);
  return read.kind === "ok" ? { kind: "ok", body: read.body.toString("utf-8") } : read;
}

/** The discriminated outcome of {@link readCappedNoFollowBuffer}: the raw-bytes sibling of {@link CappedLeafRead}. */
export type CappedLeafReadBuffer =
  | { kind: "absent" }
  | { kind: "unavailable" }
  | { kind: "ok"; body: Buffer };

/**
 * Open a leaf via {@link openCappedNoFollow} and read its RAW BYTES (no
 * text-decoding) — for callers that must decode strictly themselves (e.g. a
 * fatal `TextDecoder` that must fail closed on invalid UTF-8 rather than let
 * Node's implicit `utf-8` decode silently substitute replacement characters).
 * Same O_NOFOLLOW|O_NONBLOCK open / fstat regular+cap core as
 * {@link readCappedNoFollow}; only the final read differs.
 *
 * @param filePath - The leaf path (under an already-confined private dir).
 * @param maxBytes - The inclusive byte ceiling; a larger leaf is `unavailable`.
 * @returns The discriminated read outcome, carrying a `Buffer` on `ok`.
 */
export async function readCappedNoFollowBuffer(filePath: string, maxBytes: number): Promise<CappedLeafReadBuffer> {
  const opened = await openCappedNoFollow(filePath, maxBytes);
  if (opened.kind !== "ok") return opened;
  try {
    // The file may grow after its size was checked, so the read itself is capped too.
    const body = await readBoundedBytes(opened.handle, maxBytes);
    return body.length <= maxBytes ? { kind: "ok", body } : { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  } finally {
    await opened.handle.close().catch(() => {});
  }
}

/** Test-only seam: fires between open and the {dev,ino} binding check (mirrors {@link readConfinedPageOutcome}). */
export interface ReadLeafOptions {
  afterOpenForTest?: () => Promise<void>;
  beforePostReadCheckForTest?: () => Promise<void>;
  /** Authoritative stores refuse hard-linked aliases. */
  requireSingleLink?: boolean;
}

/**
 * Resolve `root`'s realpath and rebuild `expectedDir` under it; null if root is
 * gone. `expectedDir` must be expressed under the LEXICAL `path.resolve(root)`
 * (an in-root join, NOT realpath'd) — this re-anchors its in-root remainder
 * against `realpath(root)` so confinement is invariant to the symlink form root
 * was supplied in (e.g. `/var` vs `/private/var` on macOS). Exported so callers
 * outside this module (e.g. the artifact write-side preflight in `apply.ts`) can
 * root-anchor a directory against the SAME canonical-path discipline the read
 * side uses, rather than duplicating it.
 */
export async function resolveExpectedReal(root: string, expectedDir: string): Promise<string | null> {
  const lexicalRoot = path.resolve(root), lexicalExpected = path.resolve(expectedDir);
  if (!isInsideDir(lexicalExpected, lexicalRoot)) return null;
  const realRoot = await realpath(root).catch(() => null);
  if (realRoot === null) return null;
  return path.join(realRoot, path.relative(lexicalRoot, lexicalExpected));
}

/** Classify an `open()` failure as a clean ABSENT (`ENOENT`) vs an UNAVAILABLE fault. */
function classifyLeafOpenError(err: unknown): "absent" | "unavailable" {
  return (err as NodeJS.ErrnoException)?.code === "ENOENT" ? "absent" : "unavailable";
}

/**
 * The two complementary post-open checks — each catches what the other misses:
 *  1. PARENT REALPATH: realpath(dirname(leaf)) must equal the canonical dir built from
 *     the REAL root + literal validated segments. Catches the STATIC escape — a
 *     symlinked parent dir — which the inode check alone misses (lstat only
 *     no-follows the FINAL component; it traverses symlinked parents, so open and
 *     lstat would agree on the same outside file).
 *  2. INODE BINDING: lstat the canonical in-root leaf and require {dev,ino} to match
 *     the opened handle's. Catches the swap-out→open→swap-back RACE, which the parent
 *     check alone misses (the parent looks canonical again by check time).
 * The leaf is never realpath'd (that would follow a symlink). Returns the canonical
 * leaf's `lstat` when both pass, else null: matching {dev,ino} make it the
 * HANDLE'S OWN inode (held open, so never reused), so its size and link count are
 * the handle's, as of this check.
 */
export async function passesPostOpenChecks(leaf: string, expectedReal: string, canonicalLeaf: string, opened: { dev: number; ino: number; physicalId: string }): Promise<Stats | null> {
  const parentReal = await realpath(path.dirname(leaf)).catch(() => null);
  if (parentReal !== expectedReal) return null;
  return canonicalLeafOf(canonicalLeaf, opened);
}

async function canonicalLeafOf(canonicalLeaf: string, opened: { dev: number; ino: number; physicalId: string }): Promise<Stats | null> {
  const canonical = await lstat(canonicalLeaf).catch(() => null);
  if (canonical === null) return null;
  // This binding fails closed: an exact look that faults is "not proven the same file", like a failed lstat above.
  const same = await sameFileIdentity(canonical, opened, () => lstat(canonicalLeaf, { bigint: true })).catch(() => false);
  return same ? canonical : null;
}

/** The canonical form of the in-root `lexicalPath` when `observedReal` (a realpath just taken of it) equals that form, else null. */
export async function expectedRealMatching(root: string, lexicalPath: string, observedReal: string | null): Promise<string | null> {
  if (observedReal === null || !isInsideDir(lexicalPath, path.resolve(root))) return null;
  if (observedReal === lexicalPath) return lexicalPath;
  const expected = await resolveExpectedReal(root, lexicalPath);
  return expected === observedReal ? expected : null;
}

/** A confirmed-in-root, confirmed-regular open handle, or the absent/unavailable outcome that stopped short of one. */
export type ConfinedLeafOpen = { kind: "absent" } | { kind: "unavailable" } | ConfirmedLeafOpen;

/** A confined open that passed both post-open checks, its handle still open and owned by the caller. */
export type ConfirmedLeafOpen = {
  kind: "confirmed"; handle: FileHandle; size: number; dev: number; ino: number;
  /** The leaf's physical identity, `<dev>:<ino>` spelled from a BIGINT fstat of this handle: exact where `dev`/`ino` (Numbers) round above 2^53 (NTFS file ids). */
  physicalId: string;
  mode: number; uid: number; nlink: number;
  mtimeMs: number; ctimeMs: number; leaf: string; expectedReal: string; canonicalLeaf: string;
  beforePostReadCheckForTest?: () => Promise<void>;
};

/** Close `handle` (best-effort) then return `result` — avoids repeating the close-then-return pair at every early-exit branch below. */
async function closeReturning<T>(handle: FileHandle, result: T): Promise<T> {
  await handle.close().catch(() => {});
  return result;
}

/**
 * Open the LITERAL leaf O_NOFOLLOW, `fstat` the HANDLE, and require
 * {@link passesPostOpenChecks} — WITHOUT making any byte-cap decision. This is
 * the shared core behind both {@link readConfinedLeaf} (every root-anchored
 * reader capped to `unavailable`) and the artifact store's `readArtifactBody`
 * (capped to a distinguishable `oversize` outcome): the cap POLICY differs per
 * caller, but the confinement PROOF must not — cap decisions are made only on a
 * `confirmed` (i.e. already-confinement-proven) open. On `confirmed` the handle
 * is STILL OPEN for the caller to read (or not) and close; every other outcome
 * has already closed it. `expectedDir` is a LEXICAL in-root join (see
 * {@link resolveExpectedReal}). The open's own `fstat` (which proved the handle
 * regular) is the identity checked; the root is resolved only when the parent's
 * realpath is not already the lexical expected dir ({@link expectedRealMatching}).
 */
export async function openConfinedLeaf(root: string, leaf: string, expectedDir: string, opts: ReadLeafOptions = {}): Promise<ConfinedLeafOpen> {
  const lexicalExpected = path.resolve(expectedDir);
  if (!isInsideDir(lexicalExpected, path.resolve(root))) return { kind: "unavailable" };
  let handle: FileHandle, opened: Stats;
  try {
    ({ handle, stat: opened } = await openRegularNoFollow(leaf, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK));
  } catch (err) {
    if (classifyLeafOpenError(err) !== "absent") return { kind: "unavailable" };
    return await hasCanonicalExistingAncestor(root, lexicalExpected) ? { kind: "absent" } : { kind: "unavailable" };
  }
  try {
    if (opts.requireSingleLink && opened.nlink !== 1) return await closeReturning(handle, { kind: "unavailable" });
    if (opts.afterOpenForTest) await opts.afterOpenForTest();
    const expectedReal = await expectedRealMatching(root, lexicalExpected, await realpath(path.dirname(leaf)).catch(() => null));
    return await confirmOpenedLeaf(handle, opened, leaf, expectedReal, opts.beforePostReadCheckForTest);
  } catch {
    return await closeReturning(handle, { kind: "unavailable" });
  }
}

/** Whether both numbers are integers a Number holds exactly (below 2^53), so a Number `dev`/`ino` compare is already exact. */
function isExactIdentity(stats: { dev: number; ino: number }): boolean {
  return Number.isSafeInteger(stats.dev) && Number.isSafeInteger(stats.ino);
}

/**
 * `<dev>:<ino>` of the open HANDLE, exact. Number `dev`/`ino` lose precision above 2^53, and NTFS file ids (a 64-bit file
 * reference) are routinely larger, so two distinct files can share one Number identity. When both numbers are safe
 * integers they ARE the exact values and no further stat is made; otherwise a bigint `fstat` of the same handle (no
 * second pathname lookup) spells it. A failing `fstat` THROWS: it is an I/O fault, not an identity answer, and each
 * caller classifies it (unreadable, or unavailable when it fails closed).
 */
async function physicalIdOf(handle: FileHandle, stats: { dev: number; ino: number }): Promise<string> {
  if (isExactIdentity(stats)) return `${stats.dev}:${stats.ino}`;
  const exact = await handle.stat({ bigint: true });
  return `${exact.dev}:${exact.ino}`;
}

/**
 * Whether `current` (a path's Number stat) is the very file whose handle reported `opened`. Unequal Numbers are never
 * the same file. Equal Numbers are decided at once when they are exact; when they round (above 2^53) they could be two
 * different files, so `exactLook` re-reads the path with a bigint stat and its `<dev>:<ino>` must equal the handle's
 * `physicalId`: a different id is `false` (a mismatch). A failing look THROWS, so a fault is never mistaken for a
 * mismatch; callers classify it (readable-vs-absent callers as unreadable, fail-closed callers as unavailable).
 */
export async function sameFileIdentity(
  current: { dev: number; ino: number },
  opened: { dev: number; ino: number; physicalId: string },
  exactLook: () => Promise<{ dev: bigint; ino: bigint }>,
): Promise<boolean> {
  if (current.dev !== opened.dev || current.ino !== opened.ino) return false;
  if (isExactIdentity(current)) return true;
  const exact = await exactLook();
  return `${exact.dev}:${exact.ino}` === opened.physicalId;
}

/** The INODE BINDING that ends every confined open, once the parent proof that followed the open is in: `expectedReal` is the parent's canonical in-root path, or null when that proof failed. */
export async function confirmOpenedLeaf(
  handle: FileHandle, opened: Stats, leaf: string, expectedReal: string | null,
  beforePostReadCheckForTest?: () => Promise<void>,
): Promise<ConfinedLeafOpen> {
  if (expectedReal === null) return closeReturning(handle, { kind: "unavailable" });
  const canonicalLeaf = path.join(expectedReal, path.basename(leaf));
  let physicalId: string;
  try {
    physicalId = await physicalIdOf(handle, opened);
  } catch {
    return closeReturning(handle, { kind: "unavailable" });
  }
  if ((await canonicalLeafOf(canonicalLeaf, { dev: opened.dev, ino: opened.ino, physicalId })) === null) return closeReturning(handle, { kind: "unavailable" });
  return { kind: "confirmed", handle, size: opened.size, dev: opened.dev, ino: opened.ino, physicalId,
    mode: opened.mode, uid: opened.uid, nlink: opened.nlink, mtimeMs: opened.mtimeMs, ctimeMs: opened.ctimeMs, leaf, expectedReal, canonicalLeaf,
    beforePostReadCheckForTest };
}

/**
 * Read a CONFIRMED-open leaf's bytes if within `maxBytes`, else invoke
 * `onOversize` with the actual fstat'd size — the one place the two capped
 * readers diverge ({@link readConfinedLeaf} caps oversize to `unavailable`; the
 * artifact body reader caps it to a distinguishable `oversize`). Always closes
 * the handle.
 */
export async function readWithinCapOrElse<T>(opened: ConfirmedLeafOpen, maxBytes: number, onOversize: (actualBytes: number) => T): Promise<CappedLeafRead | T> {
  const result = await readConfirmedBufferOrElse(opened, maxBytes, onOversize);
  if (typeof result !== "object" || result === null || !("kind" in result) || result.kind !== "ok") {
    return result as CappedLeafRead | T;
  }
  try {
    return { kind: "ok", body: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.body) };
  } catch { return { kind: "unavailable" }; }
}

/** Exact bytes from the same confined handle; no decoding or second path open. */
export async function readConfirmedBufferOrElse<T>(opened: ConfirmedLeafOpen, maxBytes: number, onOversize: (actualBytes: number) => T): Promise<CappedLeafReadBuffer | T> {
  try {
    if (opened.size > maxBytes) return onOversize(opened.size);
    const bytes = await readBoundedBytes(opened.handle, maxBytes);
    await opened.beforePostReadCheckForTest?.();
    const after = await passesPostOpenChecks(opened.leaf, opened.expectedReal, opened.canonicalLeaf, opened);
    if (after === null || after.nlink !== opened.nlink) return { kind: "unavailable" };
    if (bytes.length > maxBytes) return onOversize(after.size);
    if (after.size !== opened.size || bytes.length !== opened.size) return { kind: "unavailable" };
    return { kind: "ok", body: bytes };
  } catch {
    return { kind: "unavailable" };
  } finally {
    await opened.handle.close().catch(() => {});
  }
}

async function hasCanonicalExistingAncestor(root: string, lexicalExpected: string): Promise<boolean> {
  const lexicalRoot = path.resolve(root);
  for (let lexical = lexicalExpected; isInsideDir(lexical, lexicalRoot); lexical = path.dirname(lexical)) {
    const observed = await existingRealpath(lexical);
    if (observed === "fault") return false;
    if (observed !== "missing") return await expectedRealMatching(root, lexical, observed) !== null;
    if (lexical === lexicalRoot) return false;
  }
  return false;
}

/** realpath of `lexical`; "missing" only when neither it nor an entry at it exists, "fault" otherwise. */
export async function existingRealpath(lexical: string): Promise<string | "missing" | "fault"> {
  try {
    return await realpath(lexical);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "fault";
    return lstat(lexical).then(() => "fault" as const, (lstatError: NodeJS.ErrnoException) =>
      lstatError.code === "ENOENT" ? "missing" as const : "fault" as const);
  }
}


/** Read at most one byte beyond the cap, including when the inode grows mid-read. */
export async function readBoundedBytes(handle: FileHandle, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  const chunkBytes = 64 * 1024;
  while (length <= maxBytes) {
    const chunk = Buffer.alloc(Math.min(chunkBytes, maxBytes + 1 - length));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
    chunks.push(chunk.subarray(0, bytesRead));
    length += bytesRead;
    // A read may return less than asked before the end; only an empty one is the end.
    if (bytesRead === 0) break;
  }
  return Buffer.concat(chunks, length);
}

/**
 * ROOT-ANCHORED, HANDLE-BOUND no-follow-leaf read, capping oversize to
 * `unavailable`. Unlike {@link readCappedNoFollow} (which trusts an
 * already-confined private-dir leaf), this re-proves the leaf sits at the
 * canonical path under `realpath(root)` on the OPENED HANDLE — defeating a
 * symlinked PARENT dir (a leaf whose parent resolves outside root) and the
 * swap-out→open→swap-back parent race via the {dev,ino} binding. Used by the
 * artifact manifest reader and the intent-journal pre-state capture, whose
 * targets can be attacker-influenced through their parent directory. See
 * {@link passesPostOpenChecks} for the confinement rationale.
 */
export async function readConfinedLeaf(root: string, leaf: string, expectedDir: string, maxBytes: number, opts: ReadLeafOptions = {}): Promise<CappedLeafRead> {
  const opened = await openConfinedLeaf(root, leaf, expectedDir, opts);
  if (opened.kind !== "confirmed") return opened;
  return readWithinCapOrElse(opened, maxBytes, () => ({ kind: "unavailable" as const }));
}

/** Binary sibling of the confined text reader, with identical cap and path policy. */
export async function readConfinedLeafBuffer(root: string, leaf: string, expectedDir: string, maxBytes: number, opts: ReadLeafOptions = {}): Promise<CappedLeafReadBuffer> {
  const opened = await openConfinedLeaf(root, leaf, expectedDir, opts);
  if (opened.kind !== "confirmed") return opened;
  return readConfirmedBufferOrElse(opened, maxBytes, () => ({ kind: "unavailable" as const }));
}

/** Test-only seam: lets a test interpose between `open` and the post-check. */
export interface ReadConfinedPageOptions extends StrictIoOptions {
  /**
   * Invoked AFTER the handle is opened and `fstat`ed but BEFORE the post-open
   * `{dev,ino}` re-check. Tests use it to perform a deterministic filesystem
   * swap so the swap-back race is exercised for real (not mocked away).
   */
  afterOpenForTest?: () => Promise<void>;
}

/**
 * The discriminated outcome of {@link readConfinedPageOutcome}, distinguishing the
 * two cases the null-returning {@link readConfinedPage} conflates: a page that is
 * genuinely UNAVAILABLE as trusted evidence (absent, escaping, symlinked, non-
 * regular, or open-raced — a CLEAN "not there") versus one whose read FAULTED (a
 * raw I/O errno: `EACCES`/`EMFILE`/`ENFILE`/`EIO` — "cannot verify"). A caller
 * that must park-vs-deny on that distinction reads the outcome; one that only
 * needs the bytes keeps using {@link readConfinedPage}.
 */
export type ConfinedPageRead =
  | { kind: "ok"; body: string }
  | { kind: "absent" }
  | { kind: "unreadable"; cause: NodeJS.ErrnoException };

/** Classify an `open()` failure: a clean not-there vs a genuine I/O fault. */
function classifyConfinedError(err: NodeJS.ErrnoException): Exclude<ConfinedPageRead, { kind: "ok" }> {
  if (err instanceof NoFollowOpenError || err.code === "ENOENT" || err.code === "ELOOP") return { kind: "absent" };
  return typeof err.code === "string" ? { kind: "unreadable", cause: err } : { kind: "absent" };
}

/**
 * Read a page at `capturedRealpath` as a discriminated {@link ConfinedPageRead},
 * returning `ok` only when the OPENED file is provably the regular file at that
 * realpath inside `expectedCanonicalDir`. A confinement reject (realpath drift,
 * escaping dir, symlinked leaf, non-regular file, inode-swap race) is `absent`; a
 * raw I/O errno (`EACCES`/`EMFILE`/`ENFILE`/`EIO`) is `unreadable`. Opens with
 * `O_NONBLOCK` too, so a planted FIFO leaf cannot BLOCK the open forever (a local
 * DoS `O_NOFOLLOW` alone does not stop) — it returns immediately and the `isFile`
 * gate rejects it.
 *
 * @param capturedRealpath - A realpath captured by the caller's confined scan.
 * @param expectedCanonicalDir - The trusted canonical directory it must stay in.
 * @param opts - Test-only seam (see {@link ReadConfinedPageOptions}).
 */
export async function readConfinedPageOutcome(
  capturedRealpath: string,
  expectedCanonicalDir: string,
  opts: ReadConfinedPageOptions = {},
): Promise<ConfinedPageRead> {
  const result = await readConfinedPageWith(capturedRealpath, expectedCanonicalDir, (handle) => handle.readFile("utf-8"), opts);
  return result.kind === "ok" ? { kind: "ok", body: result.value } : result;
}

/**
 * Reuse the page read's handle-bound confinement proof with a caller-selected
 * reader (e.g. metadata only). The callback borrows the handle, and receives
 * the handle's `fstat` taken at open, before any byte is read; this helper
 * closes the handle in finally. Strict I/O is opt-in so existing read
 * defaults remain.
 */
export async function readConfinedPageWith<T>(
  capturedRealpath: string,
  expectedCanonicalDir: string,
  read: (handle: FileHandle, opened: Stats) => Promise<T>,
  opts: ReadConfinedPageOptions = {},
): Promise<{ kind: "ok"; value: T } | Exclude<ConfinedPageRead, { kind: "ok" }>> {
  if (!isInsideDir(capturedRealpath, expectedCanonicalDir)) return { kind: "absent" };
  let handle: FileHandle, opened: Stats;
  try {
    ({ handle, stat: opened } = await openRegularNoFollow(capturedRealpath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK));
  } catch (err) {
    return classifyConfinedError(err as NodeJS.ErrnoException);
  }
  try {
    if (opts.afterOpenForTest) await opts.afterOpenForTest();
    // A failing exact look (EIO, EACCES) throws out of here to classifyConfinedError: unreadable, never absent.
    const physicalId = await physicalIdOf(handle, opened);
    if (!(await stillBoundToHandle(capturedRealpath, expectedCanonicalDir, { dev: opened.dev, ino: opened.ino, physicalId }, opts))) return { kind: "absent" };
    return { kind: "ok", value: await read(handle, opened) };
  } catch (err) {
    return classifyConfinedError(err as NodeJS.ErrnoException);
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Read a page at `capturedRealpath`, returning its content only when the OPENED
 * file is provably the regular file at that realpath inside
 * `expectedCanonicalDir`. Returns `null` (fail closed) on any mismatch/error —
 * a thin projection of {@link readConfinedPageOutcome} for callers that do not
 * need to tell a clean absence from a read fault.
 *
 * @param capturedRealpath - A realpath captured by the caller's confined scan.
 * @param expectedCanonicalDir - The trusted canonical directory it must stay in.
 * @param opts - Test-only seam (see {@link ReadConfinedPageOptions}).
 */
export async function readConfinedPage(
  capturedRealpath: string,
  expectedCanonicalDir: string,
  opts: ReadConfinedPageOptions = {},
): Promise<string | null> {
  const read = await readConfinedPageOutcome(capturedRealpath, expectedCanonicalDir, opts);
  return read.kind === "ok" ? read.body : null;
}

/** True when the expected path still resolves inside the dir to the SAME inode. */
async function stillBoundToHandle(
  capturedRealpath: string,
  expectedCanonicalDir: string,
  opened: { dev: number; ino: number; physicalId: string },
  opts: StrictIoOptions = {},
): Promise<boolean> {
  const real = await safeRealpath(capturedRealpath, opts);
  if (real !== capturedRealpath || !isInsideDir(real, expectedCanonicalDir)) return false;
  return sameFileIdentity(await stat(real), opened, () => stat(real, { bigint: true }));
}
