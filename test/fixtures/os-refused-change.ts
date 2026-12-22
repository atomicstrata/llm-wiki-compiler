/**
 * @file test/fixtures/os-refused-change.ts
 * @description Lets a regression test attempt an adversarial filesystem change from inside a production hook (swap
 * a directory, replace a bound file) on a platform where the operating system may refuse it outright.
 *
 * WHY WINDOWS REFUSES. Microsoft documents the NTFS rename rules in `FILE_RENAME_INFORMATION`: "A file cannot be
 * renamed if it has any open handles", "A file cannot be renamed if a file with the same name exists and has open
 * handles", and "A directory cannot be renamed if it or any of its subdirectories contains a file that has open
 * handles". The code under test holds exactly such handles (the bound destination parent and leaf) at the moment
 * its test hook runs, so `rename` of that parent, or over that leaf, fails on Windows (libuv reports
 * ERROR_ACCESS_DENIED / ERROR_SHARING_VIOLATION as EPERM or EBUSY) instead of racing the write. POSIX renames
 * succeed, which is the case the swap tests were written for.
 *
 * WHAT IT IS NOT. It never accepts a refusal on POSIX, and it accepts only those three error codes from a
 * `rename` on win32. A caller still has to assert what the refusal proves: the attempted change did not happen
 * and the original bytes are intact.
 */

const REFUSAL_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/** What an attempted change that the OS refused looks like. */
export interface OsRefusal { code: string; syscall: string | undefined }

/**
 * Run `change`; on Windows return the refusal if the OS refused it with a sharing/permission error, and `null`
 * when it succeeded. On every other platform, and for any other error, the error propagates.
 */
export async function attemptRefusableChange(change: () => Promise<void>): Promise<OsRefusal | null> {
  try {
    await change();
    return null;
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException;
    if (process.platform === "win32" && code !== undefined && REFUSAL_CODES.has(code) && syscall === "rename") return { code, syscall };
    throw error;
  }
}
