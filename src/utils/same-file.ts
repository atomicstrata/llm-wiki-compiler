/**
 * @file src/utils/same-file.ts
 * @description Whether two names are ONE regular file, decided from exact bigint `lstat` identity. A resumed
 * half-finished link-then-unlink commit (prune staging, quarantine move) may unlink a second name only when it provably
 * names the same file as the first. Number `dev`/`ino` cannot prove that on NTFS: 64-bit file ids above 2^53 round, and
 * two different adjacent files can report one Number identity (Microsoft: the volume serial plus the file index identify
 * a file; libuv copies the full 64-bit index, which a Number then rounds). The bigint stat does not round.
 *
 * Link count is deliberately NOT part of the decision. The protocol links the destination before unlinking the source,
 * so a true pair has at least two links, but it does not forbid a source that already had other links; equal exact
 * identity is the proof, and requiring `nlink === 2` would break such a legitimate state.
 */

import { lstat } from "node:fs/promises";

/**
 * True only when both names are regular files (no symlink) with the same exact, non-zero `dev` and `ino`. Any fault
 * reading either name answers false, so a caller refusing on false never unlinks on an unproven pair.
 */
export async function namesOneRegularFile(first: string, second: string): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([lstat(first, { bigint: true }), lstat(second, { bigint: true })]);
    const regular = (stat: typeof left): boolean => stat.isFile() && !stat.isSymbolicLink() && stat.ino !== 0n;
    return regular(left) && regular(right) && left.dev === right.dev && left.ino === right.ino;
  } catch {
    return false;
  }
}
