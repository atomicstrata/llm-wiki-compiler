/**
 * @file Exercise atomic publication with NTFS-sized file identities (#325).
 * Keep real file operations, but shift regular-file inode numbers above 2^53
 * on both handle and path observations, rounding only Number-mode requests.
 */
import { describe, expect, it } from "bun:test";
import fs, { type Stats, type BigIntStats } from "node:fs";
import { open, mkdtemp, readFile, readdir, rm, writeFile, link } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicWrite, atomicWriteNoReplaceDurable, AtomicWriteCollisionError } from "../src/utils/atomic-write.js";
import { assertPathNamesInode } from "../src/utils/atomic-write-no-replace-durable.js";

/** Preserve identity across hard links and force an odd, unrepresentable ID. */
function largeId(stat: Stats | BigIntStats) {
  if (stat.isFile()) {
    const id = (1n << 53n) + 2n * BigInt(stat.ino) + 1n;
    stat.ino = typeof stat.ino === "bigint" ? id : Number(id);
  }
  return stat;
}

/** Scope both stat overrides to a single test and restore them even on failure. */
async function withLargeIds(run: (target: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bigint-ino-"));
  const probe = await open(path.join(dir, "probe"), "wx");
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const original = prototype.stat;
  const lstat = fs.lstatSync;
  try {
    prototype.stat = async function (...args: unknown[]) {
      return largeId(await original.apply(this, args));
    };
    const simulated = new Proxy(lstat, {
      apply(fn, self, args) {
        const stat = Reflect.apply(fn, self, args);
        return stat && largeId(stat);
      },
    });
    if (!Reflect.set(fs, "lstatSync", simulated)) throw new Error("cannot simulate large IDs");
    await run(path.join(dir, "target"));
  } finally {
    Reflect.set(fs, "lstatSync", lstat);
    prototype.stat = original;
    await rm(dir, { recursive: true, force: true });
  }
}

describe("bigint file identity (issue #325)", () => {
  it("publishes ordinary writes and still refuses rounded identity", () => withLargeIds(async target => {
    await atomicWrite(target, "body");
    const rounded = fs.lstatSync(target);
    expect(Number.isSafeInteger(rounded.ino)).toBe(false);
    await expect(assertPathNamesInode(target, rounded)).rejects.toThrow("imprecise identity");
    await assertPathNamesInode(target, fs.lstatSync(target, { bigint: true }));
  }));

  it("publishes a durable file without leaving aliases", () => withLargeIds(async target => {
    await atomicWriteNoReplaceDurable(target, "body", { mode: 0o600 });
    expect(await readFile(target, "utf8")).toBe("body");
    expect((await readdir(path.dirname(target))).sort()).toEqual(["probe", "target"]);
  }));

  it("syncs an exact existing file and reports a collision", () => withLargeIds(async target => {
    await writeFile(target, "body");
    let synced = false;
    await expect(atomicWriteNoReplaceDurable(target, "body", {
      beforeExistingFileSyncForTest: async () => { synced = true; },
    })).rejects.toBeInstanceOf(AtomicWriteCollisionError);
    expect(synced).toBe(true);
  }));

  it("recovers a writing/ready pair and later a committed alias", () => withLargeIds(async target => {
    await writeFile(target + ".writing", "body");
    await link(target + ".writing", target + ".tmp");
    await atomicWriteNoReplaceDurable(target, "body");
    await link(target, target + ".tmp");
    await expect(atomicWriteNoReplaceDurable(target, "body")).rejects.toBeInstanceOf(AtomicWriteCollisionError);
    expect(fs.lstatSync(target).nlink).toBe(1);
    expect(await readFile(target, "utf8")).toBe("body");
  }));
});
