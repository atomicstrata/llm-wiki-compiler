/**
 * @file test/segments/retire-barrier-own-proof.test.ts
 * @description Whether a scale-down can prove the barrier it published is its own when the host cannot supply a
 * comparable process start identity (Windows records an owner with a pid and no start time, so the owner reads as
 * `unobservable-unrecorded`, never `live`). The own-PID `serializeOwner` seam produces exactly that owner shape on
 * any host. The proof is an in-memory record of THIS process's successful publication (canonical root, token, plan
 * digest and the exact leaf identity), dropped when the barrier is removed; the pid alone never authorizes, and a
 * barrier on disk that this process did not publish, or that was replaced, is refused. Where the owner carries an
 * identity the positive check is unchanged and needs no record (covered by the existing downgrade suites).
 */
import { link, mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { barrierHeldBy, publishRetireBarrier, removeRetireBarrier } from "../../src/segments/retire-barrier.js";
import { ownPidOwnerSeamPerTest } from "../fixtures/scoped-test-roots.js";

const PLAN = "a".repeat(64);
const OTHER_PLAN = "b".repeat(64);
const BARRIER = ".llmwiki/indexed-retire.json";
let root = "";

ownPidOwnerSeamPerTest();
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "barrier-own-")));
  await mkdir(path.join(root, ".llmwiki"), { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("an own barrier with an owner that has no start identity", () => {
  it("is held by the process that published it, for exactly its token and plan", async () => {
    const token = await publishRetireBarrier(root, PLAN);
    expect(await barrierHeldBy(root, token, PLAN)).toBe(true);
  });

  it("is not held under another token, another plan, or another root", async () => {
    const token = await publishRetireBarrier(root, PLAN);
    expect(await barrierHeldBy(root, "0".repeat(32), PLAN)).toBe(false);
    expect(await barrierHeldBy(root, token, OTHER_PLAN)).toBe(false);
    const elsewhere = await realpath(await mkdtemp(path.join(tmpdir(), "barrier-elsewhere-")));
    try { expect(await barrierHeldBy(elsewhere, token, PLAN)).toBe(false); } finally { await rm(elsewhere, { recursive: true, force: true }); }
  });

  /** Publish, remove, and write the SAME bytes back by hand: this process holds no record of that leaf. */
  async function handWrittenCopy(): Promise<string> {
    const token = await publishRetireBarrier(root, PLAN);
    const bytes = await readFile(path.join(root, BARRIER), "utf8");
    await removeRetireBarrier(root, { token });
    expect(await barrierHeldBy(root, token, PLAN)).toBe(false); // the record is dropped with the barrier
    await writeFile(path.join(root, BARRIER), bytes, { mode: 0o600 });
    return token;
  }

  it("is not held once the SAME file was rewritten in place to the same length (inode and size unchanged, stamp changed)", async () => {
    const token = await publishRetireBarrier(root, PLAN);
    const leaf = path.join(root, BARRIER);
    const before = await stat(leaf, { bigint: true });
    // Replace the trailing newline with a space: still parseable JSON, same inode, same size.
    const handle = await open(leaf, "r+");
    try { await handle.write(" ", before.size - 1n === 0n ? 0 : Number(before.size - 1n)); } finally { await handle.close(); }
    // The modification time is set explicitly so the case does not depend on clock resolution.
    await utimes(leaf, new Date(1_000_000_000_000), new Date(1_000_000_000_000));
    const after = await stat(leaf, { bigint: true });
    expect([after.ino, after.size]).toEqual([before.ino, before.size]);
    expect(after.mtimeNs).not.toBe(before.mtimeNs);
    expect(await barrierHeldBy(root, token, PLAN)).toBe(false);
  });

  it("is not held after the barrier was removed and recreated (the record is dropped with it)", async () => {
    const token = await handWrittenCopy();
    expect(await barrierHeldBy(root, token, PLAN)).toBe(false);
    expect(await barrierHeldBy(root, token, OTHER_PLAN)).toBe(false);
  });

  it("is not held once the barrier was replaced by another file with the same bytes (a different leaf identity)", async () => {
    const token = await publishRetireBarrier(root, PLAN);
    const leaf = path.join(root, BARRIER);
    const bytes = await readFile(leaf, "utf8");
    await rename(leaf, `${leaf}.aside`);
    await writeFile(leaf, bytes, { mode: 0o600 });
    expect(await barrierHeldBy(root, token, PLAN)).toBe(false);
  });

  it("is not held when the leaf gained a second link (not the single-link leaf that was published)", async () => {
    const token = await publishRetireBarrier(root, PLAN);
    await link(path.join(root, BARRIER), path.join(root, ".llmwiki", "alias"));
    expect(await barrierHeldBy(root, token, PLAN)).toBe(false);
  });
});
