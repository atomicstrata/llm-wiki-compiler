/**
 * @file test/directory-binding.test.ts
 * @description The shared exact-identity directory binding: the strict open stays refused where the flags are
 * missing and Windows' portable binding is not selected, the portable binding is forced on any host, a volume
 * that reports no file id cannot bind, and a swapped or linked directory is refused.
 */
import { afterEach, beforeEach, expect, it } from "bun:test";
import { constants as fsConstants, type BigIntStats } from "node:fs";
import { mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { assertExactDirectoryIdentity, exactIdentityOf, openBoundDirectory } from "../src/utils/directory-binding.js";

let root = "";
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "directory-binding-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("binds a real directory portably by exact identity, and refuses it once swapped", async () => {
  const dir = path.join(root, "bound");
  await mkdir(dir);
  const { handle, exact } = await openBoundDirectory(dir, true);
  try {
    await assertExactDirectoryIdentity(handle, dir, exact!);
    await rename(dir, path.join(root, "moved"));
    await mkdir(dir);
    await expect(assertExactDirectoryIdentity(handle, dir, exact!)).rejects.toThrow(/changed/);
  } finally {
    await handle.close();
  }
});

it("refuses a linked directory before opening it portably", async () => {
  const real = path.join(root, "real");
  const link = path.join(root, "link");
  await mkdir(real);
  await symlink(real, link, process.platform === "win32" ? "junction" : "dir");
  await expect(openBoundDirectory(link, true)).rejects.toThrow(/link or not a directory/);
});

it("cannot bind a directory whose volume reports no file id", () => {
  expect(() => exactIdentityOf({ dev: 1n, ino: 0n } as BigIntStats)).toThrow(/link or not a directory/);
  expect(exactIdentityOf({ dev: 1n, ino: 5n } as BigIntStats)).toEqual({ dev: 1n, ino: 5n });
});

it("uses the strict kernel open when the portable binding is not selected, and refuses it where the flags are missing", async () => {
  // Read the flags exactly as the module under test does, so a module mock left by another file cannot mislead.
  const flagsPresent = Boolean(fsConstants.O_DIRECTORY && fsConstants.O_NOFOLLOW && fsConstants.O_NONBLOCK);
  if (!flagsPresent) {
    await expect(openBoundDirectory(root, false)).rejects.toThrow(/directory anchoring is not supported/);
    return;
  }
  const { handle, exact } = await openBoundDirectory(root, false);
  await handle.close();
  expect(exact).toBeUndefined();
});
