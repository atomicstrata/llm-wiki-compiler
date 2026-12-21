/**
 * Platform-specific file failures for tests that need a REAL operating-system refusal.
 *
 * - {@link expectRenameOverDirectoryRefused}: renaming a file over a directory fails with `EISDIR` on POSIX
 *   and `EPERM` on Windows. Both are the `rename` syscall, and the directory must survive untouched.
 * - {@link denyCreate} / {@link allowCreate}: make one disposable test directory refuse the creation of files and
 *   subdirectories in it (`chmod 500` on POSIX; on Windows an ACL deny of add-file and add-subdirectory for the
 *   current user on THAT directory object only, with no inheritance) and restore it. The denial is proven by a
 *   real create attempt before it is returned, so a test never counts a refusal that was not actually in force.
 * - {@link denyRead} / {@link allowRead}: make one disposable test file unreadable (`chmod 000` on POSIX; on
 *   Windows an ACL deny of read-data for the current user on that file alone) and put it back. They never
 *   touch a parent directory's permissions, and `allowRead` is safe to call on a file that is already readable.
 *   The denial is proven by a real read attempt before `denyRead` returns.
 * - {@link denyListing} / {@link denyDirectoryAccess} / {@link allowListing}: make one disposable directory refuse
 *   enumeration (`chmod 100` / `chmod 000` on POSIX; on Windows an ACL deny of list-directory for the current user
 *   on that directory object only) and restore it. The denial is proven by a real `readdir` before it returns, and
 *   every proof that fails, for any reason, undoes the denial first.
 * - {@link denyDeletion} / {@link allowDeletion}: make the DIRECT FILES of one disposable flat directory impossible to
 *   delete while they stay readable and the directory stays listable and writable-by-name where the platform allows
 *   (`chmod 500` on POSIX). Windows deletes a file when the caller holds DELETE on the file OR FILE_DELETE_CHILD on its
 *   parent (Microsoft, DeleteFileW: "To delete or rename a file, you must have either delete permission on the file,
 *   or delete subfolders and files permission on the parent directory"), so BOTH are denied: `(DE)` (the advanced, parenthesised
 *   "Delete" right) on each existing file and `(DC)` ("Delete child") on the directory. icacls lists `D` as a SIMPLE right
 *   that is written WITHOUT parentheses, and a parenthesised `(D)` was observed to deny reading as well as deleting (it
 *   made `readFile` fail EPERM), so the advanced `(DE)` is the one that leaves the file readable (Microsoft icacls). The mechanism is proven on a separate probe file and directory (a probe inside the
 *   directory would be an unexpected entry), and every failed proof undoes what it applied.
 *
 * LIMITS ON WINDOWS (Microsoft Learn, icacls and File Security and Access Rights): the ACL deny is `(RD)`, "read
 * data/list directory", on that one object, not inherited. It makes the directory unlistable (the proof is a real
 * `readdir`) and a file unreadable, but it is NOT traversal denial: a parent's ACL does not control a child, and
 * FILE_TRAVERSE ("X") is only enforced when users lose the bypass-traverse-checking privilege, which they keep by
 * default, so leaves inside a list-denied directory still open by path. `chmod 000` (no traversal) and `chmod 100`
 * (traversal without listing) are two different POSIX faults; Windows can express only the listing denial, so
 * `denyListing` and `denyDirectoryAccess` are the same denial there. Tests that depend on the difference assert the
 * observable outcome of a failed listing, never that children are unreachable.
 */
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { lstatSync } from "node:fs";
import { promisify } from "node:util";
import { expect } from "bun:test";

const run = promisify(execFile);
const IS_WINDOWS = process.platform === "win32";
const READ_DATA_DENY = "(RD)";
/** DELETE on a file (advanced right `DE`, which leaves it readable) and delete-child on the directory holding it. */
const DELETE_DENY = "(DE)";
const DELETE_CHILD_DENY = "(DC)";
/** Add-file and add-subdirectory, applied to the directory object only (no OI/CI inheritance flags). */
const CREATE_IN_DIRECTORY_DENY = "(WD,AD)";
const PROBE_NAME = ".llmwiki-create-probe";

/**
 * The code the HOST gives for a name beneath a regular file: `ENOTDIR` on POSIX, `ENOENT` on Windows (libuv maps
 * ERROR_PATH_NOT_FOUND to ENOENT). It is read from a raw `lstat` of `<file>/child`, so it is the operating system's own
 * answer, and it is pinned to `ENOTDIR` anywhere that is not Windows so the POSIX contract cannot drift unseen.
 */
export function codeBeneathFile(file: string): "ENOTDIR" | "ENOENT" {
  let code: unknown;
  try { lstatSync(path.join(file, "child")); } catch (error) { code = (error as NodeJS.ErrnoException).code; }
  if (code !== "ENOTDIR" && code !== "ENOENT") throw new Error(`unexpected code beneath a file: ${String(code)}`);
  if (!IS_WINDOWS && code !== "ENOTDIR") throw new Error(`a POSIX host answered ${code} beneath a file, not ENOTDIR`);
  return code;
}

/** The exact error a file-over-directory rename produces on this platform. */
export function renameOverDirectoryError(): { code: "EISDIR" | "EPERM"; syscall: "rename" } {
  return { code: IS_WINDOWS ? "EPERM" : "EISDIR", syscall: "rename" };
}

/** Require `attempt` to reject with the platform's rename-over-directory error and leave `directory` a directory. */
export async function expectRenameOverDirectoryRefused(attempt: Promise<unknown>, directory: string): Promise<void> {
  await expect(attempt).rejects.toMatchObject(renameOverDirectoryError());
  expect((await stat(directory)).isDirectory()).toBe(true);
}

/**
 * Require `attempt` to fail with EACCES or EPERM, the proof that a denial is in force. Whatever else happens (the
 * attempt succeeding, or failing with any other code) the denial is undone before this throws, so a failed proof
 * never leaves a disposable ACL or mode behind.
 */
export async function requireDenied(attempt: Promise<unknown>, what: string, undo: () => Promise<void>): Promise<void> {
  const outcome = await attempt.then(() => "succeeded" as const, (error: NodeJS.ErrnoException) => error);
  if (outcome !== "succeeded" && (outcome.code === "EACCES" || outcome.code === "EPERM")) return;
  await undo();
  if (outcome === "succeeded") throw new Error(`the ${what} denial is not in force on this host (running as an administrator?)`);
  throw new Error(`the ${what} denial probe failed with ${outcome.code ?? "an unexpected error"}, not EACCES or EPERM: ${outcome.message}`);
}

/** Make `file` unreadable to the current user, without touching anything else; proven by a real read. */
export async function denyRead(file: string): Promise<void> {
  if (!(await stat(file)).isFile()) throw new Error(`denyRead needs a regular file (use denyDirectoryAccess for a directory): ${file}`);
  if (IS_WINDOWS) await run("icacls", [file, "/deny", `${os.userInfo().username}:${READ_DATA_DENY}`]);
  else await chmod(file, 0o000);
  await requireDenied(readFile(file), `read of ${file}`, () => allowRead(file));
}

/** Undo {@link denyRead} so the file can be read, rewritten and removed again; POSIX restores `posixMode` (0644 unless a test needs its private 0600 back). */
export async function allowRead(file: string, posixMode = 0o644): Promise<void> {
  if (!IS_WINDOWS) return chmod(file, posixMode);
  await run("icacls", [file, "/remove:d", os.userInfo().username]);
}

/**
 * Make `directory` refuse to create files and subdirectories in it, for the current user, and prove it: a real
 * exclusive create must fail with EACCES or EPERM. A denial that is not in force (for example POSIX `chmod`
 * running as root) throws instead of letting a test pass without a fault. Existing entries stay readable.
 */
export async function denyCreate(directory: string): Promise<void> {
  if (IS_WINDOWS) await run("icacls", [directory, "/deny", `${os.userInfo().username}:${CREATE_IN_DIRECTORY_DENY}`]);
  else await chmod(directory, 0o500);
  const probe = path.join(directory, PROBE_NAME);
  const created = await writeFile(probe, "x", { flag: "wx" }).then(() => true, (error: NodeJS.ErrnoException) => {
    expect(["EACCES", "EPERM"]).toContain(error.code);
    return false;
  });
  if (created) {
    await rm(probe, { force: true });
    throw new Error(`the create denial on ${directory} is not in force on this host (running as an administrator?)`);
  }
}

/** Undo {@link denyCreate}; safe on a directory that was never denied. */
export async function allowCreate(directory: string): Promise<void> {
  if (IS_WINDOWS) await run("icacls", [directory, "/remove:d", os.userInfo().username]);
  else await chmod(directory, 0o700);
}

/** Deny enumeration of `directory` (an ACL list-directory deny on Windows, `posixMode` elsewhere), proven by `readdir`. */
async function denyDirectory(directory: string, posixMode: number): Promise<void> {
  if (IS_WINDOWS) await run("icacls", [directory, "/deny", `${os.userInfo().username}:${READ_DATA_DENY}`]);
  else await chmod(directory, posixMode);
  await requireDenied(readdir(directory), `listing of ${directory}`, () => allowListing(directory));
}

/**
 * Make `directory` refuse enumeration for the current user while paths of leaves inside it still open, and prove it
 * with a real `readdir`. POSIX keeps the execute-only mode (`chmod 100`) the tests always used.
 */
export function denyListing(directory: string): Promise<void> {
  return denyDirectory(directory, 0o100);
}

/**
 * Make `directory` unreadable for the current user: no listing at all (`chmod 000` on POSIX, the same list deny as
 * {@link denyListing} on Windows, whose ACL cannot withhold traversal this way), proven by a real `readdir`.
 */
export function denyDirectoryAccess(directory: string): Promise<void> {
  return denyDirectory(directory, 0o000);
}

/** Undo {@link denyListing} or {@link denyDirectoryAccess} so the directory can be listed and removed again; safe on one never denied. */
export async function allowListing(directory: string): Promise<void> {
  if (IS_WINDOWS) await run("icacls", [directory, "/remove:d", os.userInfo().username]);
  else await chmod(directory, 0o700);
}

/** Run an icacls deny/remove for `target`, with `perm` for a deny. */
async function acl(target: string, action: "deny" | "remove", perm = ""): Promise<void> {
  const user = os.userInfo().username;
  await run("icacls", action === "deny" ? [target, "/deny", `${user}:${perm}`] : [target, "/remove:d", user]);
}

/** The regular files directly inside `directory`. */
async function directFiles(directory: string): Promise<string[]> {
  return (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => path.join(directory, entry.name));
}

/** Make the direct files of `directory` undeletable (see the file header); proven by the same denial on a probe first. */
export async function denyDeletion(directory: string): Promise<void> {
  if (!IS_WINDOWS) return chmod(directory, 0o500);
  const probeDirectory = await mkdtemp(path.join(os.tmpdir(), "llmwiki-delete-probe-"));
  const probe = path.join(probeDirectory, "probe");
  await writeFile(probe, "x");
  const undo = async (): Promise<void> => { await allowDeletion(probeDirectory).catch(() => {}); await rm(probeDirectory, { recursive: true, force: true }); };
  try {
    await acl(probe, "deny", DELETE_DENY);
    await acl(probeDirectory, "deny", DELETE_CHILD_DENY);
    // `unlink`, the call production deletes with (confined-delete.ts); Bun on Windows answers EFAULT, not EPERM, for `rm`.
    await requireDenied(unlink(probe), `deletion of ${probe}`, async () => {});
    await readFile(probe); // the denial must leave the bytes readable: a deny that also blocks reads is the wrong right
  } catch (error) {
    await undo();
    throw error;
  }
  await undo();
  try {
    for (const file of await directFiles(directory)) await acl(file, "deny", DELETE_DENY);
    await acl(directory, "deny", DELETE_CHILD_DENY);
  } catch (error) {
    await allowDeletion(directory).catch(() => {}); // never leave a half-applied denial behind
    throw error;
  }
}

/** Undo {@link denyDeletion} so the directory and its files can be removed again; safe on one never denied. */
export async function allowDeletion(directory: string): Promise<void> {
  if (!IS_WINDOWS) return chmod(directory, 0o700);
  await acl(directory, "remove");
  for (const file of await directFiles(directory)) await acl(file, "remove");
}
