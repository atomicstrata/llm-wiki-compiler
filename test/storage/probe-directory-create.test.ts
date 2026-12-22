/**
 * @file test/storage/probe-directory-create.test.ts
 * @description `probeDirectory(..., "write")` must prove a directory accepts a NEW file where `access` cannot: Node's
 * `fs.access` makes no ACL check on Windows, and the right to create entries (icacls WD/AD) is separate from the
 * rights to delete or change one. The create probe is forced here (`createProbe: true`) so the Windows path runs on any
 * host, with `access` made to answer yes so only the create can say no.
 *
 * Witnesses: a directory that denies create (the shared proven fixture) is NOT writable even though access passes; a
 * writable one is, and the probe leaves nothing behind; a pre-existing foreign file is never touched or deleted; a
 * list probe and the default POSIX write probe create nothing; and the directory is re-bound afterwards.
 */
import * as fsp from "node:fs/promises";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { probeDirectory } from "../../src/storage/disk-guarded-leaves.js";
import { captureCandidateDirectoryBinding } from "../../src/storage/disk-record-directory.js";
import { allowCreate, denyCreate } from "../fixtures/platform-file-errors.js";

let root = "";
let target = "";
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "probe-create-")));
  target = path.join(root, "candidates");
  await mkdir(target);
  await writeFile(path.join(target, "foreign.json"), "{}");
});
afterEach(async () => {
  await allowCreate(target).catch(() => {});
  await rm(root, { recursive: true, force: true });
});

async function bound() {
  const binding = await captureCandidateDirectoryBinding(root, "candidates");
  if (binding === null) throw new Error("fixture directory is not bindable");
  return binding;
}

describe("probeDirectory write with the create probe", () => {
  it("refuses a directory that denies create although access says yes, and leaves it untouched", async () => {
    if (process.getuid?.() === 0) return; // a POSIX mode cannot deny root; denyCreate itself refuses there
    const binding = await bound();
    await denyCreate(target);
    const access = spyOn(fsp, "access").mockResolvedValue(undefined);
    try {
      expect(await probeDirectory(root, binding, "write", { createProbe: true })).toBe(false);
    } finally { access.mockRestore(); }
    await allowCreate(target);
    expect(await readdir(target)).toEqual(["foreign.json"]);
  });

  it("accepts a writable directory, removes only its own probe and never touches a foreign file", async () => {
    const binding = await bound();
    expect(await probeDirectory(root, binding, "write", { createProbe: true })).toBe(true);
    expect(await readdir(target)).toEqual(["foreign.json"]);
    expect(await readFile(path.join(target, "foreign.json"), "utf8")).toBe("{}");
  });

  it("is not satisfied when the bound directory was replaced, and creates nothing in the replacement", async () => {
    const binding = await bound();
    await fsp.rename(target, path.join(root, "moved"));
    await mkdir(target);
    expect(await probeDirectory(root, binding, "write", { createProbe: true })).toBe(false);
    expect(await readdir(target)).toEqual([]);
  });

  it("creates nothing for a list probe or for the default POSIX write probe", async () => {
    const binding = await bound();
    const created = spyOn(fsp, "open");
    try {
      expect(await probeDirectory(root, binding, "list")).toBe(true);
      if (process.platform !== "win32") expect(await probeDirectory(root, binding, "write")).toBe(true);
      expect(created.mock.calls.filter(([file]) => String(file).includes(".llmwiki-write-probe-"))).toEqual([]);
    } finally { created.mockRestore(); }
  });
});
