/**
 * @file scripts/public-boundary/tar.mjs
 * @description The system `tar` on npm tarballs and `git archive` output,
 * called the way GNU tar and bsdtar alike read it.
 *
 * Git for Windows puts GNU tar ahead of the system's bsdtar on PATH, and there
 * a call that names an archive by its absolute path stops the gate: GNU tar
 * reads the drive letter of `D:\...\llmwiki-core-1.6.0.tgz` as the host of a
 * remote archive (`Cannot connect to D: resolve failed`), and it cannot
 * extract into a `-C` directory spelled with backslashes. So tar runs from the
 * directory holding the archive and names the archive by its base name, a
 * directory given to `-C` is spelled with forward slashes, and what
 * `git archive` writes goes in through stdin. bsdtar reads all of that the
 * same, and on macOS and Linux nothing changes.
 */

import { execFileSync } from "node:child_process";
import path from "node:path";

/** A directory as `-C` takes it from either tar, on every platform. */
const directoryForTar = (directory) => directory.split(path.sep).join("/");

/** Create the gzipped tarball `file` of `member`, a directory under `source`; the directory holding `file` exists. */
export function createTarball(file, source, member) {
  execFileSync("tar", ["-czf", path.basename(file), "-C", directoryForTar(source), member], { cwd: path.dirname(file) });
}

/** Extract the gzipped tarball `file` into `directory`. */
export function extractTarball(file, directory) {
  execFileSync("tar", ["-xzf", path.basename(file), "-C", directoryForTar(directory)], { cwd: path.dirname(file) });
}

/** Extract the plain tar `archive` (what `git archive` writes) into `directory`. */
export function extractPlainTar(archive, directory) {
  execFileSync("tar", ["-x", "-C", directoryForTar(directory)], { input: archive });
}

/** One entry of the gzipped tarball `file`, as `tar -xzO` writes it to stdout. */
export function readTarballEntry(file, entry, options) {
  return execFileSync("tar", ["-xzOf", path.basename(file), entry], { cwd: path.dirname(file), ...options });
}
