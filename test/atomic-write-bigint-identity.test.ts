/**
 * @file Exercise atomic publication with NTFS-sized file identities (#325).
 * Keep real file operations, but shift file and candidate directory IDs above 2^53
 * on both handle and path observations, rounding only Number-mode requests.
 */
import { describe, expect, it, spyOn } from "bun:test";
import * as promises from "node:fs/promises";
import fs, { type Stats, type BigIntStats } from "node:fs";
import { open, mkdtemp, readFile, readdir, rm, writeFile, link } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicWrite, atomicWriteNoReplaceDurable, AtomicWriteCollisionError } from "../src/utils/atomic-write.js";
import { assertPathNamesInode } from "../src/utils/atomic-write-no-replace-durable.js";
import { publishDowngradeEvidence } from "../src/scale/downgrade-evidence-write.js";
import { writeCandidate, deleteCandidate, archiveCandidate } from "../src/compiler/candidates.js";
import { captureCandidateCustody, moveCandidateWithCustody } from "../src/compiler/candidate-custody.js";
import { captureCandidateCustodyReceipt } from "../src/compiler/candidate-custody-snapshot.js";

/** Preserve identity across hard links and force an odd, unrepresentable ID. */
function largeId(stat: Stats | BigIntStats) {
  if (stat.isFile() || stat.isDirectory()) {
    const id = (1n << 53n) + 2n * BigInt(stat.ino) + 1n;
    stat.ino = typeof stat.ino === "bigint" ? id : Number(id);
  }
  return stat;
}

/** Cover both asynchronous evidence reads and the synchronous metadata wrapper. */
function simulateAsyncIds() {
  const original = promises.lstat;
  return spyOn(promises, "lstat").mockImplementation(new Proxy(original, {
    async apply(fn, self, args) {
      return largeId(await Reflect.apply(fn, self, args));
    },
  }));
}

/** Scope stat overrides to a single test and restore them even on failure. */
async function withLargeIds(run: (target: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bigint-ino-"));
  const probe = await open(path.join(dir, "probe"), "wx");
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const original = prototype.stat;
  const lstat = fs.lstatSync;
  const asyncStat = simulateAsyncIds();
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
    asyncStat.mockRestore();
    Reflect.set(fs, "lstatSync", lstat);
    prototype.stat = original;
    await rm(dir, { recursive: true, force: true });
  }
}

describe("bigint file identity (issue #325)", () => {
  it.each(["committed", "ready", "writing", "writing+ready"])(
    "replays scale-down evidence after a stop at %s", state => withLargeIds(async target => {
      const root = path.dirname(target);
      const value = { count: 42 };
      const bytes = JSON.stringify(value) + "\n";
      const ready = target + ".tmp";
      const writing = target + ".writing";
      if (state === "writing") {
        await writeFile(writing, bytes.slice(0, 4), { mode: 0o600 });
      } else {
        await writeFile(ready, bytes, { mode: 0o600 });
        if (state === "committed") await link(ready, target);
        if (state === "writing+ready") await link(ready, writing);
      }
      const leaf = { root, relative: path.basename(target), maxBytes: 128, replayReady: true };
      await publishDowngradeEvidence(leaf, value);
      expect(await readFile(target, "utf8")).toBe(bytes);
      expect(fs.lstatSync(target).nlink).toBe(1);
      expect((await readdir(root)).sort()).toEqual(["probe", "target"]);
    }),
  );

  it("clears the approved candidate with a large file and store ID", () => withLargeIds(async target => {
    const root = path.dirname(target);
    const { id } = await writeCandidate(root, { title: "Test", slug: "test", summary: "", sources: [], body: "Body" });
    expect(await deleteCandidate(root, id)).toBe(true);
  }));

  it("retains exact candidate and store IDs across dedup, archive, restore and deletion", () => withLargeIds(async target => {
    const root = path.dirname(target);
    const draft = { title: "Test", slug: "test", summary: "", sources: [], body: "Original" };
    const { id } = await writeCandidate(root, draft);
    const updated = await writeCandidate(root, { ...draft, body: "Updated" });
    expect(updated.id).toBe(id);
    const { receipt } = (await captureCandidateCustody(root, id))!;
    for (const identity of [receipt.fileIdentity, receipt.storeIdentity]) {
      expect(typeof identity.ino).toBe("bigint");
      expect(identity.ino > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
      const rounded = { ...identity, ino: Number(identity.ino) };
      expect(() => captureCandidateCustodyReceipt({ ...receipt, fileIdentity: rounded })).toThrow();
    }
    expect(await archiveCandidate(root, id)).toBe(true);
    expect(await moveCandidateWithCustody({ root, fileId: id, direction: "restore", receipt })).toBe(true);
    expect(await deleteCandidate(root, id)).toBe(true);
    expect(await captureCandidateCustody(root, id)).toBeNull();
  }));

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
