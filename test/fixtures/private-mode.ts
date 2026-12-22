/**
 * @file test/fixtures/private-mode.ts
 * @description The two mode facts a private-leaf test needs on every platform. POSIX reports and compares all
 * permission bits, so a test may plant any wrong mode (0644, 0640) and assert an exact 0600. Windows has no
 * permission bits: Node reports 0666 for a writable file and 0444 for a read-only one, so the only genuinely wrong
 * mode there is read-only, and "private" can only mean read/write (no ACL is inspected, nothing about secrecy is
 * claimed). {@link wrongPrivateMode} gives the mode to plant for a negative case; {@link isPrivateMode} is the same
 * judgment the production protocols make, for positive assertions.
 */
import { hasPrivateFileMode } from "../../src/utils/atomic-write-no-replace-durable.js";

/** The mode a negative case plants: `posixMode` (any bits that are not 0600) on POSIX, a read-only 0444 on Windows. */
export function wrongPrivateMode(posixMode: number): number {
  return process.platform === "win32" ? 0o444 : posixMode;
}

/** Whether `mode` is the private mode `requested` as this platform can express it (exact bits on POSIX). */
export function isPrivateMode(mode: number | bigint, requested = 0o600): boolean {
  return hasPrivateFileMode(BigInt(mode), requested);
}
