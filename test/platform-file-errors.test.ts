/**
 * @file test/platform-file-errors.test.ts
 * @description The directory create-denial fixture really denies creation (files and subdirectories) for the
 * current user on that directory only, leaves existing entries readable, is proven before it returns, and is fully
 * restorable. (Running as root defeats a POSIX mode denial; the fixture must then refuse rather than pretend.)
 */
import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { allowCreate, allowDeletion, allowListing, denyDeletion, allowRead, denyCreate, denyDirectoryAccess, denyListing, denyRead, requireDenied } from "./fixtures/platform-file-errors.js";

let root = "";
let directory = "";
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "create-denial-"));
  directory = path.join(root, "guarded");
  await mkdir(directory);
  await mkdir(path.join(directory, "child"));
  await writeFile(path.join(directory, "existing"), "kept");
});
afterEach(async () => {
  await allowCreate(directory).catch(() => {});
  await rm(root, { recursive: true, force: true });
});

it("denies creating files and subdirectories, keeps existing entries readable, and restores", async () => {
  if (process.getuid?.() === 0) {
    await expect(denyCreate(directory)).rejects.toThrow(/not in force/);
    return;
  }
  await denyCreate(directory);
  await expect(writeFile(path.join(directory, "new"), "x", { flag: "wx" })).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) });
  await expect(mkdir(path.join(directory, "sub"))).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) });
  expect(await readFile(path.join(directory, "existing"), "utf8")).toBe("kept");
  await allowCreate(directory);
  await writeFile(path.join(directory, "new"), "ok", { flag: "wx" });
  await mkdir(path.join(directory, "sub"));
  expect(await readFile(path.join(directory, "new"), "utf8")).toBe("ok");
});

it("denies only the directory it was given, not its siblings or children", async () => {
  if (process.getuid?.() === 0) return expect(denyCreate(directory)).rejects.toThrow(/not in force/);
  const sibling = path.join(root, "sibling");
  await mkdir(sibling);
  await denyCreate(directory);
  await writeFile(path.join(sibling, "fine"), "ok", { flag: "wx" });
  // A child directory that already existed stays fully writable: only the guarded directory refuses creation.
  await writeFile(path.join(directory, "child", "fine"), "ok", { flag: "wx" });
  await mkdir(path.join(directory, "child", "nested"));
  expect(await readFile(path.join(directory, "child", "fine"), "utf8")).toBe("ok");
  await expect(writeFile(path.join(directory, "refused"), "x", { flag: "wx" })).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) });
  await allowCreate(directory);
});

// The proof of a denial: only EACCES or EPERM counts, and a proof that fails any other way undoes the denial first.
it.each(["EACCES", "EPERM"])("accepts %s as proof of a denial and leaves it in force", async (code) => {
  let undone = false;
  await requireDenied(Promise.reject(Object.assign(new Error(code), { code })), "probe", async () => { undone = true; });
  expect(undone).toBe(false);
});

it("undoes the denial and throws when the probe succeeds (not in force)", async () => {
  let undone = false;
  await expect(requireDenied(Promise.resolve("read"), "probe", async () => { undone = true; })).rejects.toThrow(/not in force/);
  expect(undone).toBe(true);
});

it("undoes the denial and throws when the probe fails with any other code", async () => {
  let undone = false;
  const unrelated = Object.assign(new Error("no such file"), { code: "ENOENT" });
  await expect(requireDenied(Promise.reject(unrelated), "probe", async () => { undone = true; })).rejects.toThrow(/ENOENT/);
  expect(undone).toBe(true);
});

it("restores the private mode a caller names after a read denial (the epoch key must come back 0600)", async () => {
  const file = path.join(directory, "key");
  await writeFile(file, "k");
  await denyRead(file);
  await allowRead(file, 0o600);
  expect(await readFile(file, "utf8")).toBe("k");
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
});

it("undoes a list denial so the directory lists and the denial can be repeated", async () => {
  await denyDirectoryAccess(directory);
  await allowListing(directory);
  expect((await readdir(directory)).sort()).toEqual(["child", "existing"]);
  await denyListing(directory);
  await allowListing(directory);
  expect((await readdir(directory)).length).toBe(2);
});

it("denies deleting the direct files of a directory, keeps them readable, and restores so they can be removed", async () => {
  if (process.getuid?.() === 0) return; // a POSIX mode cannot deny root; the gc suite refuses there too
  const flat = path.join(root, "flat");
  await mkdir(flat);
  await writeFile(path.join(flat, "a.bin"), "kept");
  await denyDeletion(flat);
  try {
    await expect(unlink(path.join(flat, "a.bin"))).rejects.toMatchObject({ code: expect.stringMatching(/^(EACCES|EPERM)$/) });
    expect(await readFile(path.join(flat, "a.bin"), "utf8")).toBe("kept");
    expect(await readdir(flat)).toEqual(["a.bin"]);
  } finally {
    await allowDeletion(flat);
  }
  await unlink(path.join(flat, "a.bin"));
  expect(await readdir(flat)).toEqual([]);
});
