/**
 * @file test/capability-providers/package-archive-directory-binding.test.ts
 * @description The Windows directory binding of provider archives: no-follow flags are absent there, so a
 * directory is bound by pre-open lstat, an exact bigint handle identity and path rechecks. The portable path
 * is pinned (`portable: true`) so it runs on any host with real files and real links; native Windows junctions
 * are exercised by package-archive.test.ts. The strict POSIX path and the preserved error cause are checked too.
 */
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, rename, symlink, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "bun:test";
import {
  assertExactDirectoryIdentity, openProviderDirectory,
} from "../../src/capability-providers/packages/archive-directory-binding.js";
import { verifyProviderTree } from "../../src/capability-providers/packages/archive.js";
import { providerDistribution, removeProviderFixtureRoot } from "../fixtures/capability-provider-package.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(removeProviderFixtureRoot)));

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "llmwiki-provider-binding-"));
  roots.push(root);
  return root;
}

describe("portable provider directory binding", () => {
  it("binds a real directory by exact bigint identity", async () => {
    const root = await temporaryRoot();
    const { handle, exact } = await openProviderDirectory(root, true);
    try {
      const opened = await handle.stat({ bigint: true });
      expect(exact).toEqual({ dev: opened.dev, ino: opened.ino });
      await assertExactDirectoryIdentity(handle, root, exact!);
    } finally {
      await handle.close();
    }
  });

  it("refuses a directory link, a file and a missing path before any handle is used", async () => {
    const root = await temporaryRoot();
    const outside = await temporaryRoot();
    await symlink(outside, path.join(root, "link"), process.platform === "win32" ? "junction" : "dir");
    await writeFile(path.join(root, "file"), "x");
    for (const target of ["link", "file", "missing"]) {
      await expect(openProviderDirectory(path.join(root, target), true)).rejects.toThrow();
    }
    await expect(openProviderDirectory(path.join(root, "link"), true)).rejects.toThrow(/link or not a directory/);
  });

  it("detects a directory swapped after it was bound", async () => {
    const root = await temporaryRoot();
    const bound = path.join(root, "bound");
    await mkdir(bound);
    const { handle, exact } = await openProviderDirectory(bound, true);
    try {
      await rename(bound, path.join(root, "moved"));
      await mkdir(bound);
      await expect(assertExactDirectoryIdentity(handle, bound, exact!)).rejects.toThrow(/changed/);
    } finally {
      await handle.close();
    }
  });
});

describe("provider directory binding on the strict path", () => {
  it("keeps strict no-follow binding on POSIX and explicitly refuses directory anchoring on Windows", async () => {
    const root = await temporaryRoot();
    if (process.platform === "win32") {
      await expect(openProviderDirectory(root, false)).rejects.toThrow("directory anchoring is not supported on this platform");
      return;
    }
    const { handle, exact } = await openProviderDirectory(root, false);
    await handle.close();
    expect(exact).toBeUndefined();
  });

  it("keeps the underlying cause when a root cannot be bound", async () => {
    const fixture = providerDistribution();
    const missing = path.join(await temporaryRoot(), "missing");
    const failure = await verifyProviderTree(missing, fixture.artifact as never).catch((error: Error) => error);
    expect((failure as Error).message).toBe("provider package root or directory is unavailable");
    expect((failure as Error).cause).toBeInstanceOf(Error);
  });
});
