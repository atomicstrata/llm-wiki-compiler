/**
 * @file test/atomic-write-strict-directory-sync.test.ts
 * @description Strict atomic writes on the REAL runtime, with no mocks: POSIX binds directories with no-follow
 * handles, Windows opens them read-write and syncs them after exact bigint identity checks. Either way a strict
 * write must publish, really sync the leaf directory, keep no-replace semantics, and refuse (never sync) a
 * directory that was replaced with a link.
 */
import { describe, expect, it } from "bun:test";
import { mkdir, readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AtomicWriteCollisionError, atomicStreamCreateOnlyDurable, atomicWrite, atomicWriteNoReplaceDurable,
} from "../src/utils/atomic-write.js";
import { useTempRoot } from "./fixtures/temp-root.js";

const root = useTempRoot();
const linkType = process.platform === "win32" ? "junction" : "dir";

/** The directories a write synced, in order, observed through the strict write's own seam. */
function syncRecorder(): { synced: string[]; beforeDirectorySyncForTest: (dir: string) => Promise<void> } {
  const synced: string[] = [];
  return { synced, beforeDirectorySyncForTest: async (dir) => { synced.push(path.resolve(dir)); } };
}

describe("strict atomic writes publish and sync their directory", () => {
  it("replaces, creates without replacing, and streams a create-only leaf, each syncing the leaf directory", async () => {
    const dir = path.join(root.dir, "sync");
    const replacing = syncRecorder(); const creating = syncRecorder(); const streaming = syncRecorder();
    await atomicWrite(path.join(dir, "replace"), "one", { confineRoot: root.dir, strictDurability: true, ...replacing });
    await atomicWrite(path.join(dir, "replace"), "two", { confineRoot: root.dir, strictDurability: true });
    await atomicWriteNoReplaceDurable(path.join(dir, "create"), "c", { confineRoot: root.dir, ...creating });
    await atomicStreamCreateOnlyDurable(dir, "stream", async (handle) => { await handle.writeFile("s"); return 1; },
      { confineRoot: root.dir, ...streaming });
    for (const recorder of [replacing, creating, streaming]) expect(recorder.synced).toContain(path.resolve(dir));
    expect([await readFile(path.join(dir, "replace"), "utf8"), await readFile(path.join(dir, "create"), "utf8"),
      await readFile(path.join(dir, "stream"), "utf8")]).toEqual(["two", "c", "s"]);
    expect((await readdir(dir)).sort()).toEqual(["create", "replace", "stream"]);
  });

  it("syncs an identical existing destination before reporting the collision, and promotes a crash-left temp", async () => {
    const dir = path.join(root.dir, "recover");
    const same = path.join(dir, "same");
    await atomicWriteNoReplaceDurable(same, "bytes", { confineRoot: root.dir });
    // Identical bytes reach the collision SYNC (a read-only handle cannot be synced on Windows).
    await expect(atomicWriteNoReplaceDurable(same, "bytes", { confineRoot: root.dir })).rejects.toBeInstanceOf(AtomicWriteCollisionError);
    expect(await readFile(same, "utf8")).toBe("bytes");
    // A valid reserved temp left by a crash is verified, SYNCED and promoted to the destination.
    const promoted = path.join(dir, "promoted");
    await writeFile(`${promoted}.tmp`, "crash-left");
    await atomicWriteNoReplaceDurable(promoted, "crash-left", { confineRoot: root.dir });
    expect(await readFile(promoted, "utf8")).toBe("crash-left");
    expect((await readdir(dir)).sort()).toEqual(["promoted", "same"]);
  });

  it("strictly overwrites a durable create-only leaf of any size and leaves no alias", async () => {
    // NTFS regression: a 1 KiB or larger create-only payload followed by a strict overwrite used to fail EPERM
    // at the overwrite's rename while the create-only writer's scratch handle had stayed open.
    for (const size of [3, 1024, 4096]) {
      const file = path.join(root.dir, `sized-${size}`, "record");
      const first = "a".repeat(size);
      const second = "b".repeat(size);
      await atomicWriteNoReplaceDurable(file, first, { confineRoot: root.dir, mode: 0o600 });
      expect(await readFile(file, "utf8")).toBe(first);
      await atomicWrite(file, second, { confineRoot: root.dir, exactParent: true, durable: true, strictDurability: true, mode: 0o600 });
      expect(await readFile(file, "utf8")).toBe(second);
      expect(await readdir(path.dirname(file))).toEqual(["record"]);
    }
  });

  it("never replaces an existing no-replace destination and leaves its bytes", async () => {
    const file = path.join(root.dir, "once", "record");
    await atomicWriteNoReplaceDurable(file, "first", { confineRoot: root.dir });
    await expect(atomicWriteNoReplaceDurable(file, "second", { confineRoot: root.dir })).rejects.toBeInstanceOf(AtomicWriteCollisionError);
    expect(await readFile(file, "utf8")).toBe("first");
    expect(await readdir(path.dirname(file))).toEqual(["record"]);
  });
});

describe("strict atomic writes refuse a replaced directory", () => {
  it("never syncs or writes through a parent swapped for a link, or proves the OS refused the swap", async () => {
    const parent = path.join(root.dir, "swap");
    const outside = path.join(root.dir, "outside");
    await mkdir(parent); await mkdir(outside);
    await writeFile(path.join(outside, "sentinel"), "outside-bytes");
    let attempt: { swapped: true } | { refused: NodeJS.ErrnoException } | undefined;
    const failure = await atomicWriteNoReplaceDurable(path.join(parent, "record"), "payload", {
      confineRoot: root.dir,
      beforeDirectorySyncForTest: async () => {
        if (attempt !== undefined) return;
        try {
          await rename(parent, `${parent}-moved`); await symlink(outside, parent, linkType);
          attempt = { swapped: true };
        } catch (error) { attempt = { refused: error as NodeJS.ErrnoException }; }
      },
    }).then(() => null, (error: Error) => error);
    const taken = attempt as typeof attempt;
    if (taken === undefined) throw new Error("the directory-sync hook never ran");
    expect(await readdir(outside)).toEqual(["sentinel"]);
    if ("swapped" in taken) {
      // POSIX: the kernel refuses to open the link (no-follow). Windows: the identity and link checks refuse it.
      if (process.platform === "win32") expect(failure?.message).toMatch(/changed|symlinked|escapes|redirect/);
      else expect(failure).toMatchObject({ syscall: "open", code: expect.stringMatching(/^(ENOTDIR|ELOOP)$/) });
      return;
    }
    // NTFS cannot rename a directory holding an open file: not a substitution, so the write completes.
    expect(process.platform).toBe("win32");
    expect(taken.refused).toMatchObject({ code: "EPERM", syscall: "rename", path: parent });
    expect(failure).toBeNull();
    expect(await readFile(path.join(parent, "record"), "utf8")).toBe("payload");
  });
});
