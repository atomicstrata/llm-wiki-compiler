/**
 * @file test/atomic-write-bigint-identity.test.ts
 * @description NTFS file IDs can exceed Number.MAX_SAFE_INTEGER. The atomic
 * write identity checks must capture the write-handle identity with bigint
 * stats, otherwise a temp handle is refused as having an imprecise identity
 * (issue #325).
 */
import { describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { lstatSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertPathNamesInode } from "../src/utils/atomic-write-no-replace-durable.js";

// A plausible NTFS file reference number: sequence 32 << 48 | MFT index 1.
// 9007199254740993 rounds to 9007199254740992 as a Number -- precision lost.
const BIG_INO = (32n << 48n) | 1n;

// https://github.com/atomicstrata/llm-wiki-compiler/issues/325
describe("bigint file identity (issue #325)", () => {
  it("refuses a Number identity beyond MAX_SAFE_INTEGER", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bigint-ino-"));
    try {
      const target = path.join(dir, "identity.md");
      writeFileSync(target, "x");
      // A Number ino at/above 2^53 cannot identify the inode; the guard refuses it.
      const rounded = { dev: 0, ino: Number(BIG_INO) } as unknown as import("node:fs").BigIntStats;
      expect(assertPathNamesInode(target, rounded)).rejects.toThrow("imprecise identity");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts an exact bigint identity", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bigint-ino-"));
    try {
      const target = path.join(dir, "identity.md");
      writeFileSync(target, "x");
      const real = lstatSync(target, { bigint: true });
      expect(assertPathNamesInode(target, real)).resolves.toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("captures write-handle identity with bigint stats", () => {
    const source = readFileSync(
      path.join(import.meta.dir, "../src/utils/atomic-write.ts"),
      "utf8",
    );
    // The bound handle's identity (both the early guard and the pinned temp)
    // must be read as bigint, matching assertPathNamesInode's bigint lstat.
    expect(source).toContain("handle.stat({ bigint: true })");
    expect(source.match(/handle\.stat\(\{ bigint: true \}\)/g)?.length).toBe(2);
  });
});
