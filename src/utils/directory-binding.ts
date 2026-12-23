/**
 * @file src/utils/directory-binding.ts
 * @description Opening and rechecking a directory by exact identity, shared by every retained-directory binding
 * (provider archives and local sources, publisher distribution verification, TAP key paths).
 *
 * POSIX keeps the strict kernel no-follow open: `O_DIRECTORY | O_NOFOLLOW | O_NONBLOCK`, all three required, and
 * a platform missing them (that is not Windows) is refused with an explicit unsupported error. Windows exposes
 * none of those flags, so it uses a portable binding that does not weaken confinement: the pathname must be a
 * real directory (not a symlink or junction, which Node reports as links) BEFORE it is opened, and the opened
 * handle, the pre-open lstat and a post-open lstat must name the same exact (bigint) device and NON-ZERO file id.
 * Callers recheck that identity before every use, so a directory swapped after binding is refused. Numeric
 * `stat` ids can round 64-bit NTFS file ids, which is why the portable binding compares bigint ids.
 */
import { constants as fsConstants, type BigIntStats } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";

/** Exact device and file id of a bound directory. */
export interface ExactDirectoryIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

/** An open directory handle, with its exact identity when it was bound portably. */
export interface OpenedBoundDirectory {
  readonly handle: FileHandle;
  readonly exact?: ExactDirectoryIdentity;
}

const LINK_OR_NOT_DIRECTORY = "directory is a link or not a directory";
const CHANGED = "directory changed during access";

/** Whether the kernel flags for the strict no-follow directory open all exist. */
function hasStrictDirectoryFlags(): boolean {
  return Boolean(fsConstants.O_DIRECTORY) && Boolean(fsConstants.O_NOFOLLOW) && Boolean(fsConstants.O_NONBLOCK);
}

/**
 * Refuse, before any effect, a platform that has neither the strict flags nor the Windows portable binding.
 *
 * @throws When directory anchoring cannot be provided here.
 */
export function assertDirectoryAnchoringAvailable(): void {
  if (!hasStrictDirectoryFlags() && process.platform !== "win32") {
    throw new Error("directory anchoring is not supported on this platform");
  }
}

/**
 * Open `directory` for binding.
 *
 * @param directory - The directory path to bind.
 * @param portable - Use the portable binding (default on `win32`) instead of the strict no-follow open.
 * @returns The handle, plus the exact identity the caller must keep rechecking on the portable path.
 * @throws When the strict open is unsupported or refused, or the portable binding cannot prove a real, unchanged directory.
 */
export async function openBoundDirectory(
  directory: string,
  portable: boolean = process.platform === "win32",
): Promise<OpenedBoundDirectory> {
  if (!portable) {
    if (!hasStrictDirectoryFlags()) throw new Error("directory anchoring is not supported on this platform");
    return { handle: await open(directory, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK | fsConstants.O_DIRECTORY) };
  }
  const before = await lstat(directory, { bigint: true });
  if (before.isSymbolicLink() || !before.isDirectory()) throw new Error(LINK_OR_NOT_DIRECTORY);
  const handle = await open(directory, fsConstants.O_RDONLY);
  try {
    const exact = exactIdentityOf(before);
    await assertExactDirectoryIdentity(handle, directory, exact);
    return { handle, exact };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

/** Require the handle and the CURRENT pathname to both still be the exact bound directory. */
export async function assertExactDirectoryIdentity(
  handle: FileHandle,
  directory: string,
  exact: ExactDirectoryIdentity,
): Promise<void> {
  const opened = await handle.stat({ bigint: true });
  const current = await lstat(directory, { bigint: true }).catch(() => null);
  if (!opened.isDirectory() || current === null || current.isSymbolicLink() || !current.isDirectory()
    || !isExact(opened, exact) || !isExact(current, exact)) {
    throw new Error(CHANGED);
  }
}

/** The exact identity of a directory's stats; a volume that reports no file id cannot bind one. */
export function exactIdentityOf(stats: BigIntStats): ExactDirectoryIdentity {
  if (stats.ino === 0n) throw new Error(LINK_OR_NOT_DIRECTORY);
  return { dev: stats.dev, ino: stats.ino };
}

function isExact(stats: BigIntStats, exact: ExactDirectoryIdentity): boolean {
  return stats.dev === exact.dev && stats.ino === exact.ino;
}
