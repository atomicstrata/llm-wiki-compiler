/**
 * @file test/utils/inventory-physical-identity.test.ts
 * @description Inventory byte arithmetic must count each PHYSICAL file once: aliases (hard links) merge, distinct
 * files never do. A Number `dev`/`ino` cannot promise the second half: integers above 2^53 round, and NTFS file ids
 * (64-bit file references) are often larger, so two distinct files can share one Number identity (observed natively:
 * 32 distinct 1 KiB files counted as 30 and a retained-source cap not enforced). The exact identity is the bigint
 * `<dev>:<ino>` of the open handle, carried as `physicalId`.
 *
 * The collision is built deterministically on any host from integers just above Number.MAX_SAFE_INTEGER; the real
 * handle witness shows the confined open reports the exact bigint spelling and the hard-link alias shares it.
 */
import { link, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { inventoryIdentity, uniqueInventoryBytes } from "../../src/utils/inventory-arithmetic.js";
import { openConfinedLeaf } from "../../src/utils/confined-read.js";
import { observeInventoryLeaf } from "../../src/utils/inventory-scan.js";

const FIRST = 2n ** 53n + 1n;
const leafOf = (ino: bigint, bytes: number, withExactId: boolean) => ({
  dev: 1, ino: Number(ino), bytes, ...(withExactId ? { physicalId: `1:${ino}` } : {}),
});

describe("uniqueInventoryBytes over ids that round to one Number", () => {
  it("precondition: two distinct bigint ids above MAX_SAFE_INTEGER convert to the same Number", () => {
    expect(FIRST).not.toBe(2n ** 53n);
    expect(Number(FIRST)).toBe(Number(2n ** 53n)); // 2^53 + 1 is not representable and rounds to even: 2^53
    expect(Number.isSafeInteger(Number(FIRST))).toBe(false);
  });

  it("counts distinct files once each when their exact ids differ, though their Number ids collide", () => {
    const distinct = [leafOf(2n ** 53n, 1024, true), leafOf(FIRST, 1024, true), leafOf(2n ** 53n + 3n, 1024, true)];
    expect(new Set(distinct.map((leaf) => leaf.ino)).size).toBeLessThan(3); // the Number ids collide
    expect(uniqueInventoryBytes(distinct)).toBe(3 * 1024);
  });

  it("still counts a true hard-link alias once, whatever its Number identity", () => {
    const alias = [leafOf(FIRST, 500, true), leafOf(FIRST, 500, true)];
    expect(uniqueInventoryBytes(alias)).toBe(500);
  });

  it("falls back to the Number identity for a leaf observed without a handle", () => {
    expect(inventoryIdentity({ dev: 3, ino: 7 })).toBe("3:7");
    expect(uniqueInventoryBytes([{ dev: 3, ino: 7, bytes: 10 }, { dev: 3, ino: 7, bytes: 10 }, { dev: 3, ino: 8, bytes: 10 }])).toBe(20);
  });
});

describe("the confined open and the inventory observation carry the handle's exact bigint identity", () => {
  let root = "";
  beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "inventory-physical-id-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("reports `<dev>:<ino>` spelled from a bigint stat, shared by a hard link and different for another file", async () => {
    const [one, alias, other] = ["one.bin", "alias.bin", "other.bin"].map((name) => path.join(root, name)) as [string, string, string];
    await writeFile(one, "same bytes");
    await link(one, alias);
    await writeFile(other, "other");
    const ids: string[] = [];
    for (const leaf of [one, alias, other]) {
      const opened = await openConfinedLeaf(root, leaf, root);
      if (opened.kind !== "confirmed") throw new Error(`expected a confirmed open of ${leaf}`);
      const exact = await stat(leaf, { bigint: true });
      expect(opened.physicalId).toBe(`${exact.dev}:${exact.ino}`);
      ids.push(opened.physicalId);
      await opened.handle.close();
    }
    expect([ids[0] === ids[1], ids[0] === ids[2]]).toEqual([true, false]);
    const observed = await observeInventoryLeaf(root, one, root);
    expect(observed).toMatchObject({ kind: "confirmed", physicalId: ids[0] });
  });
});
