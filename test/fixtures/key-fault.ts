/**
 * @file test/fixtures/key-fault.ts
 * @description Makes a private key leaf unusable to the code under test, on every platform, and hands back the undo.
 * POSIX: the wrong mode 0644, which the key health check refuses. Windows: the health check ignores POSIX modes (a
 * Windows file has no group or owner-only bits), so the same refusal is produced by a key the owner cannot read, with
 * the proven ACL read deny of `denyRead`; the returned undo restores read access and the private 0600 mode.
 */
import { chmod } from "node:fs/promises";
import { allowRead, denyRead } from "./platform-file-errors.js";

const WRONG_POSIX_MODE = 0o644;
const PRIVATE_MODE = 0o600;

/** Break `keyFile`; call the returned function in `finally` to put it back (a no-op on POSIX, where the file stays at 0644). */
export async function makeKeyUnusable(keyFile: string): Promise<() => Promise<void>> {
  if (process.platform === "win32") {
    await denyRead(keyFile);
    return () => allowRead(keyFile, PRIVATE_MODE);
  }
  await chmod(keyFile, WRONG_POSIX_MODE);
  return async () => {};
}
