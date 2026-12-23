/**
 * @file src/storage/directory-create-probe.ts
 * @description Proof that a bound directory really accepts a NEW file, for the one platform where `access` cannot say.
 * Node documents that `fs.access` makes no ACL check on Windows, and on NTFS the right to create entries
 * (FILE_ADD_FILE / FILE_ADD_SUBDIRECTORY, icacls `WD`/`AD`) is separate from the rights to delete or change an existing
 * one, so a directory can pass `access(W_OK)` and still refuse every create. The only faithful proof is to create.
 *
 * The probe is exclusive (`wx`) and uniquely named, so it never opens or replaces a file that already exists, and it removes
 * only a name it created. Before it unlinks, it re-reads that name with a bigint `lstat` and requires the handle's exact
 * identity, a regular file and a single link; anything else leaves the name alone and answers not writable. A probe that
 * cannot be removed also answers not writable rather than leaving a stray entry behind a success.
 *
 * LIMITS, the same as the guarded leaves in `disk-guarded-leaves.ts`: the `lstat` and the `unlink` are two path
 * operations, not one atomic step, so a same-user racer that swaps the unguessable probe name between them can still have
 * its replacement unlinked; the check narrows that window and detects the swap it can see, it does not exclude a racer.
 * This is a portable same-user check, not a sandbox or a native lease.
 *
 * It tests CREATION only. Deleting an existing entry needs DELETE on that entry or FILE_DELETE_CHILD on the directory
 * (Microsoft, DeleteFileW), which no probe of a new file can show, so it is not claimed here.
 */

import { randomBytes } from "node:crypto";
import { open, lstat, unlink } from "node:fs/promises";
import path from "node:path";

/** True only when a fresh uniquely named file was created in `realDir` and then removed again. */
export async function proveDirectoryCreate(realDir: string): Promise<boolean> {
  const probe = path.join(realDir, `.llmwiki-write-probe-${randomBytes(8).toString("hex")}`);
  let created: Awaited<ReturnType<typeof open>>;
  try {
    created = await open(probe, "wx", 0o600);
  } catch {
    return false;
  }
  try {
    const own = await created.stat({ bigint: true });
    await created.close();
    const named = await lstat(probe, { bigint: true });
    if (!named.isFile() || named.nlink !== 1n || named.dev !== own.dev || named.ino !== own.ino) return false;
    await unlink(probe);
    return true;
  } catch {
    await created.close().catch(() => {});
    return false;
  }
}
