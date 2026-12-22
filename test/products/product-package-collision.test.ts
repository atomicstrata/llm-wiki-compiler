/**
 * @file test/products/product-package-collision.test.ts
 * @description How a product package commit classifies a failed rename of its staged tree onto the digest
 * directory. Windows reports renaming a directory over an existing non-empty directory as EPERM (POSIX: EEXIST or
 * ENOTEMPTY), which is also what an unrelated permission failure looks like, so the commit treats EPERM as a
 * digest collision only on win32 and only when a no-follow look positively finds a real directory there. A real
 * Windows rename is simulated here by making the rename fail with that EPERM, with the platform pinned; every
 * other EPERM (absent destination, link, failed look, other platform) must surface unchanged, and a collision with
 * an invalid directory is still a `ProductPackageError`, never convergence.
 */
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { useTempRoot } from "../fixtures/temp-root.js";
import { commitProductPackage } from "../../src/products/packages/store.js";
import { digestDirectoryName } from "../../src/products/ids.js";
import { ProductPackageError } from "../../src/products/problems.js";
import { productStorePaths } from "../../src/products/paths.js";
import * as guardedLeaves from "../../src/storage/disk-guarded-leaves.js";
import * as localReads from "../../src/storage/disk-local-reads.js";
import { buildProductPackage } from "./product-package-fixture.js";

const root = useTempRoot();
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", realPlatform);
});

/**
 * Make the commit's rename onto the digest directory fail with EPERM, as Windows does on a collision. The simulated
 * platform is set only inside that failing rename, just before it throws, so the staging that precedes it runs on
 * the host's real platform (its durability rules differ per platform); `afterEach` restores it. The returned flag
 * proves the rename was actually reached.
 */
function failRenameWithEperm(simulatedPlatform: NodeJS.Platform, onFail: () => void = () => {}): { reached: boolean } {
  const state = { reached: false };
  vi.spyOn(guardedLeaves, "renameLeafUnguarded").mockImplementation(async () => {
    state.reached = true;
    onFail();
    Object.defineProperty(process, "platform", { value: simulatedPlatform, configurable: true });
    throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM", syscall: "rename" });
  });
  return state;
}

/** The commit must reject with the rename's own EPERM, unmasked, after the rename was really reached. */
async function expectOriginalEperm(commit: () => Promise<unknown>, rename: { reached: boolean }): Promise<void> {
  await expect(commit()).rejects.toMatchObject({ code: "EPERM", syscall: "rename" });
  expect(rename.reached).toBe(true);
}

/** The demo package, its digest directory, and a commit that races it. */
function scenario() {
  const pkg = buildProductPackage();
  const destination = productStorePaths(root.dir).packageDir(digestDirectoryName(pkg.manifest.packageDigest));
  return { destination, commit: () => commitProductPackage(root.dir, pkg.manifest, pkg.bytesByHex) };
}

describe("an EPERM rename onto the digest directory", () => {
  it("on win32 with a real directory there is a collision, and an invalid one is refused, not converged", async () => {
    const { destination, commit } = scenario();
    await mkdir(destination, { recursive: true });
    await writeFile(path.join(destination, "junk"), "not a package");
    const rename = failRenameWithEperm("win32");
    await expect(commit()).rejects.toThrow(ProductPackageError);
    expect(rename.reached).toBe(true);
  });

  it("keeps the original EPERM when nothing exists at the destination", async () => {
    const { commit } = scenario();
    const rename = failRenameWithEperm("win32");
    await expectOriginalEperm(commit, rename);
  });

  it("keeps the original EPERM when the destination is a link to a directory", async () => {
    const { destination, commit } = scenario();
    const target = path.join(root.dir, "elsewhere");
    await mkdir(target);
    await mkdir(path.dirname(destination), { recursive: true });
    await symlink(target, destination, "junction");
    const rename = failRenameWithEperm("win32");
    await expectOriginalEperm(commit, rename);
  });

  it("keeps the original EPERM when the look at the destination itself fails", async () => {
    const { destination, commit } = scenario();
    await mkdir(destination, { recursive: true });
    let renameFailed = false;
    const rename = failRenameWithEperm("win32", () => { renameFailed = true; });
    const realKind = localReads.locationKindNoFollow;
    vi.spyOn(localReads, "locationKindNoFollow").mockImplementation(async (location) => {
      if (renameFailed && location === destination) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return realKind(location);
    });
    await expectOriginalEperm(commit, rename);
  });

  it("is not masked on another platform, even with a real directory at the destination", async () => {
    const { destination, commit } = scenario();
    await mkdir(destination, { recursive: true });
    await writeFile(path.join(destination, "junk"), "not a package");
    const rename = failRenameWithEperm("linux");
    await expectOriginalEperm(commit, rename);
  });
});
