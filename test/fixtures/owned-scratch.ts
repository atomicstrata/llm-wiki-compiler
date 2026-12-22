/**
 * @file test/fixtures/owned-scratch.ts
 * @description A per-test scratch directory whose cleanup is tied to the one path THIS allocation returned. Being
 * inside the temporary directory is not ownership: another test run, process or tool can have a sibling there. So the
 * handle returned by {@link allocateOwnedScratch} closes over the exact allocated path and removes only that path;
 * there is no registry and no way to hand it another one. A failed allocation never produces a handle, so a hook that
 * holds `undefined` has nothing to remove (no `rm("")`). The location comes from `os.tmpdir()` (never a hard-coded
 * `/tmp`, absent on Windows), and the allocator and remover are injectable so every path is tested with harmless spies.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

type Allocator = (prefixPath: string) => Promise<string>;
type Remover = (target: string, options: { recursive: true; force: true }) => Promise<void>;

/** The one directory an allocation produced, and the only thing that may remove it. */
export interface OwnedScratch {
  readonly dir: string;
  /** Remove the allocated directory; later calls do nothing. */
  remove(remover?: Remover): Promise<void>;
}

/** True when `candidate` is an absolute path strictly below the OS temporary directory. */
function isBelowTmpdir(candidate: string): boolean {
  if (!path.isAbsolute(candidate)) return false;
  const relative = path.relative(tmpdir(), candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Allocate `<prefix>XXXXXX` under the OS temporary directory. Rejects (producing no handle) when the allocator
 * fails or answers something that is not a fresh directory below the temporary directory.
 */
export async function allocateOwnedScratch(prefix: string, allocate: Allocator = mkdtemp): Promise<OwnedScratch> {
  const dir = await allocate(path.join(tmpdir(), prefix));
  if (!isBelowTmpdir(dir)) throw new Error(`scratch allocation did not return a directory below the temporary directory: ${JSON.stringify(dir)}`);
  let removed = false;
  return {
    dir,
    async remove(remover: Remover = rm) {
      if (removed) return;
      removed = true;
      await remover(dir, { recursive: true, force: true });
    },
  };
}
