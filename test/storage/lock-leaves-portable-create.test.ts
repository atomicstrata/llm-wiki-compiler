/**
 * @file test/storage/lock-leaves-portable-create.test.ts
 * @description `createPrivateLeafExclusive` on a runtime WITHOUT `O_NOFOLLOW` (the Windows shape, simulated on any
 * host by hiding the flag and reporting `win32`). There `open(leaf, "wx")` can follow a dangling link at the final
 * name and create its target, so the leaf must never be opened for creation by name: the text goes into a fresh,
 * uniquely named sibling that is published with a no-overwrite hard link and then removed. Pinned here: an existing
 * name, a dangling link included, rejects with the raw `EEXIST` and nothing at or behind it is touched; the leaf name
 * itself is never passed to `open`; no sibling is left behind; and the written leaf is exactly the text, singly
 * linked. A missing parent keeps the raw `ENOENT`. The simulation proves the mechanism, not NTFS behaviour.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { readdir, readFile, readlink, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { settledName } from "../fixtures/settled-name.js";
import { allocateOwnedScratch, type OwnedScratch } from "../fixtures/owned-scratch.js";
import { missingFlagsFs, setNoFollowFlagsMissing } from "../fixtures/missing-nofollow-flags.js";

const openedPaths: string[] = [];
/** When set, the next sibling open is preceded by planting this content at that very path (a name collision). */
const plant = { content: undefined as string | undefined, planted: "" };
/** When armed, the next handle opened closes for real and THEN fails its `close`, as the POSIX lock-leaves test arms it. */
const closeFault = { armed: false };
const realFsPromises = { ...(await import("node:fs/promises")) };
vi.mock("node:fs", () => missingFlagsFs());
vi.mock("node:fs/promises", () => ({
  ...realFsPromises,
  open: (async (file: string, ...rest: unknown[]) => {
    openedPaths.push(String(file));
    if (plant.content !== undefined && String(file).endsWith(".new")) {
      plant.planted = String(file);
      await realFsPromises.writeFile(plant.planted, plant.content);
      plant.content = undefined;
    }
    const handle = await (realFsPromises.open as (...all: unknown[]) => Promise<{ close(): Promise<void> }>)(file, ...rest);
    if (!closeFault.armed) return handle;
    closeFault.armed = false;
    const close = handle.close.bind(handle);
    handle.close = async () => { await close(); throw new Error("close failed after closing"); };
    return handle;
  }) as typeof realFsPromises.open,
}));

import { createPrivateLeafExclusive } from "../../src/storage/disk-private-leaves.js";

const RECORD = "portable lock record";
let scratch: OwnedScratch | undefined;
const dirOf = (): string => (scratch as OwnedScratch).dir;
const at = (name: string): string => path.join(dirOf(), name);

beforeEach(async () => {
  scratch = undefined;
  plant.content = undefined;
  plant.planted = "";
  closeFault.armed = false;
  scratch = await allocateOwnedScratch("llmwiki-lock-portable-");
  openedPaths.length = 0;
  setNoFollowFlagsMissing(true, "win32");
});
afterEach(async () => {
  setNoFollowFlagsMissing(false);
  // A failed allocation leaves no handle: nothing to remove.
  await scratch?.remove();
});

const settled = settledName;

describe("createPrivateLeafExclusive without O_NOFOLLOW", () => {
  it("publishes nothing and leaves no sibling when the close fails, rejecting with that failure", async () => {
    closeFault.armed = true;
    expect(await settled(createPrivateLeafExclusive(at("leaf"), RECORD))).toBe("Error:close failed after closing");
    expect(await readdir(dirOf())).toEqual([]);
  });

  it("rejects a dangling link with the raw EEXIST, never opens the leaf by name, and creates nothing behind it", async () => {
    await symlink(at("nowhere"), at("dangling"));
    expect(await settled(createPrivateLeafExclusive(at("dangling"), RECORD))).toBe("Error:EEXIST");
    expect(openedPaths).not.toContain(at("dangling"));
    expect(await readlink(at("dangling"))).toBe(at("nowhere"));
    expect(await readdir(dirOf())).toEqual(["dangling"]);
  });

  it("rejects an existing regular file untouched, and a missing parent with the raw ENOENT", async () => {
    await writeFile(at("taken"), "kept");
    expect(await settled(createPrivateLeafExclusive(at("taken"), RECORD))).toBe("Error:EEXIST");
    expect(await settled(createPrivateLeafExclusive(at("missing/leaf"), RECORD))).toBe("Error:ENOENT");
    expect(await readFile(at("taken"), "utf-8")).toBe("kept");
    expect(await readdir(dirOf())).toEqual(["taken"]);
  });

  it("publishes exactly the text under the requested name, singly linked, with no sibling left", async () => {
    await createPrivateLeafExclusive(at("lock.scratch"), RECORD);
    expect(await readFile(at("lock.scratch"), "utf-8")).toBe(RECORD);
    expect((await stat(at("lock.scratch"))).nlink).toBe(1);
    expect(openedPaths).not.toContain(at("lock.scratch"));
    expect(await readdir(dirOf())).toEqual(["lock.scratch"]);
  });

  it("never unlinks a sibling name it did not create when that name is already taken", async () => {
    plant.content = "someone else's file";
    expect(await settled(createPrivateLeafExclusive(at("lock.scratch"), RECORD))).toBe("Error:EEXIST");
    // The collision was real: the planted file is at the sibling path and survives untouched; no leaf was published.
    expect(plant.planted).not.toBe("");
    expect(await readFile(plant.planted, "utf-8")).toBe("someone else's file");
    expect(await readdir(dirOf())).toEqual([path.basename(plant.planted)]);
  });
});
