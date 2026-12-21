/**
 * @file test/fixtures/provider-authority-support.ts
 * @description Shared assertions for provider authority tests. The production writers are used as they are on
 * every platform; these helpers only plant a portable unreadable leaf and check a typed strict-writer refusal
 * (the refusal itself is produced by genuinely unavailable durability, see missing-nofollow-flags.ts).
 */
import { lstat, readFile, symlink } from "node:fs/promises";
import path from "node:path";
import { expect } from "bun:test";
import type { AuthorizedProviderPaths } from "../../src/capability-providers/packages/paths.js";
import { withProviderStateLock } from "../../src/capability-providers/packages/state-store.js";
import { AtomicWriteStrictDurabilityUnsupportedError } from "../../src/utils/atomic-write.js";

/**
 * Plant a real unreadable leaf at `file`: a symlink to a missing target where that works, a directory junction to
 * the existing `junctionTarget` on Windows (a file symlink needs a privilege). The precondition is asserted.
 */
export async function plantUnreadableLeaf(file: string, missingTarget: string, junctionTarget: string): Promise<void> {
  if (process.platform === "win32") await symlink(junctionTarget, file, "junction");
  else await symlink(missingTarget, file);
  expect((await lstat(file)).isSymbolicLink()).toBe(true);
}

/**
 * Require a strict operator writer to have been refused with the typed unsupported error before publication:
 * nothing was published at `file` (or, for a replacement, the prior bytes are intact), and the provider state
 * lock was released.
 */
export async function expectStrictWriterRefused(
  paths: AuthorizedProviderPaths,
  attempt: Promise<unknown>,
  file: string,
  priorBytes?: Buffer,
): Promise<void> {
  await expect(attempt).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
  if (priorBytes === undefined) await expect(lstat(path.join(paths.configRoot, file))).rejects.toMatchObject({ code: "ENOENT" });
  else expect(await readFile(path.join(paths.configRoot, file))).toEqual(priorBytes);
  await expect(withProviderStateLock(paths, async () => "released")).resolves.toBe("released");
}
