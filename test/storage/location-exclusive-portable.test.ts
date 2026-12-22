/**
 * @file test/storage/location-exclusive-portable.test.ts
 * @description `createLocationTextExclusive` on a runtime WITHOUT `O_NOFOLLOW` (the Windows shape, simulated on any
 * host by hiding the flag and reporting `win32`). There `writeFile(.., {flag: "wx"})` can follow a dangling link at
 * the final name and create its target (reported for CreateFile CREATE_NEW without the reparse-point flag), so the
 * location must never be opened by name: the text goes to a unique sibling published by a no-overwrite hard link.
 * Pinned: an occupied name (file, directory, link, dangling link) rejects with the raw EEXIST and nothing at or
 * behind it is touched; the location is never passed to `open` or `writeFile`; no sibling is left behind; a missing
 * target stays absent; a missing parent keeps the raw ENOENT. The simulation proves the mechanism, not NTFS behaviour.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { mkdir, readdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { settledName } from "../fixtures/settled-name.js";
import { allocateOwnedScratch, type OwnedScratch } from "../fixtures/owned-scratch.js";
import { missingFlagsFs, setNoFollowFlagsMissing } from "../fixtures/missing-nofollow-flags.js";

const byName: string[] = [];
const realFsPromises = { ...(await import("node:fs/promises")) };
vi.mock("node:fs", () => missingFlagsFs());
vi.mock("node:fs/promises", () => ({
  ...realFsPromises,
  open: ((file: string, ...rest: unknown[]) => { byName.push(String(file)); return (realFsPromises.open as (...all: unknown[]) => unknown)(file, ...rest); }) as typeof realFsPromises.open,
  writeFile: ((file: unknown, ...rest: unknown[]) => { byName.push(String(file)); return (realFsPromises.writeFile as (...all: unknown[]) => unknown)(file, ...rest); }) as typeof realFsPromises.writeFile,
}));

import { createLocationTextExclusive } from "../../src/storage/disk-locations.js";

let scratch: OwnedScratch | undefined;
const dirOf = (): string => (scratch as OwnedScratch).dir;
const at = (name: string): string => path.join(dirOf(), name);
const settled = settledName;

beforeEach(async () => {
  scratch = undefined;
  scratch = await allocateOwnedScratch("llmwiki-location-portable-");
  byName.length = 0;
  setNoFollowFlagsMissing(true, "win32");
});
afterEach(async () => {
  setNoFollowFlagsMissing(false);
  await scratch?.remove();
});

describe("createLocationTextExclusive without O_NOFOLLOW", () => {
  it("creates exactly the text, singly linked, with no sibling left, and never opens the location by name", async () => {
    await createLocationTextExclusive(at("new.md"), "first\n");
    expect(await readFile(at("new.md"), "utf-8")).toBe("first\n");
    expect((await stat(at("new.md"))).nlink).toBe(1);
    expect(await readdir(dirOf())).toEqual(["new.md"]);
    expect(byName).not.toContain(at("new.md"));
  });

  it("rejects a dangling link with the raw EEXIST and leaves its target absent", async () => {
    await symlink(at("nowhere"), at("dangling.md"));
    expect(await settled(createLocationTextExclusive(at("dangling.md"), "second"))).toBe("Error:EEXIST");
    expect(await readlink(at("dangling.md"))).toBe(at("nowhere"));
    expect(await readdir(dirOf())).toEqual(["dangling.md"]);
  });

  it("rejects a file, a link to a file and a directory with EEXIST and changes none of them", async () => {
    await writeFile(at("file.md"), "kept");
    await symlink(at("file.md"), at("link.md"));
    await mkdir(at("dir"));
    for (const name of ["file.md", "link.md", "dir"]) expect([name, await settled(createLocationTextExclusive(at(name), "second"))]).toEqual([name, "Error:EEXIST"]);
    expect(await readFile(at("file.md"), "utf-8")).toBe("kept");
    expect((await stat(at("dir"))).isDirectory()).toBe(true);
    expect((await readdir(dirOf())).sort()).toEqual(["dir", "file.md", "link.md"]);
  });

  it("keeps the raw ENOENT for a missing parent and creates nothing", async () => {
    expect(await settled(createLocationTextExclusive(at("no-parent/x.md"), "x"))).toBe("Error:ENOENT");
    expect(await readdir(dirOf())).toEqual([]);
  });
});
