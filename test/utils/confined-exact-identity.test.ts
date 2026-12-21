/**
 * @file test/utils/confined-exact-identity.test.ts
 * @description The confined-read identity bindings compare the EXACT file identity, not a Number that rounds. NTFS
 * file ids (a 64-bit file reference, Microsoft BY_HANDLE_FILE_INFORMATION) exceed 2^53, so two distinct files can
 * report one Number `ino`; a binding that compared Numbers would accept a swapped-in different file. The exact
 * identity is the bigint `<dev>:<ino>` of the open handle (`physicalId`).
 *
 * The collision is built on any host from ids just above Number.MAX_SAFE_INTEGER. `sameFileIdentity` is the shared
 * decision; `passesPostOpenChecks` (the canonical-leaf lstat binding) is driven through it with a stubbed metadata
 * layer so a real file can present a rounding id, and a legitimate hard link (same exact id) is still accepted.
 * Safe identities must cost no extra stat.
 */
import { link, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { passesPostOpenChecks, readConfinedPageOutcome, sameFileIdentity } from "../../src/utils/confined-read.js";
import * as metadata from "../../src/utils/fs-metadata.js";
import * as noFollow from "../../src/utils/no-follow-open.js";
import { readDurableOperationLeafBuffer } from "../../src/operation-bundles/durable-leaf.js";
import { durableTempPath } from "../../src/utils/atomic-write-no-replace-durable.js";
import { observeInventoryLeaf } from "../../src/utils/inventory-scan.js";
import { scannedLeafBytes } from "../../src/utils/scanned-leaf-bytes.js";

const ROUNDING = Number(2n ** 53n); // what both 2^53 and 2^53 + 1 convert to
const FIRST = { dev: 1, ino: ROUNDING, physicalId: `1:${2n ** 53n}` };
const SECOND_EXACT = { dev: 1n, ino: 2n ** 53n + 1n };

describe("sameFileIdentity", () => {
  it("rejects two files whose Numbers collide but whose exact ids differ", async () => {
    expect(await sameFileIdentity({ dev: 1, ino: ROUNDING }, FIRST, async () => SECOND_EXACT)).toBe(false);
  });

  it("accepts the same file (a legitimate hard link: one exact id under two names)", async () => {
    expect(await sameFileIdentity({ dev: 1, ino: ROUNDING }, FIRST, async () => ({ dev: 1n, ino: 2n ** 53n }))).toBe(true);
  });

  it("makes no extra look when the identity is exact or the Numbers differ", async () => {
    const looks: string[] = [];
    const look = async () => { looks.push("look"); return SECOND_EXACT; };
    expect(await sameFileIdentity({ dev: 1, ino: 5 }, { dev: 1, ino: 5, physicalId: "1:5" }, look)).toBe(true);
    expect(await sameFileIdentity({ dev: 1, ino: 6 }, { dev: 1, ino: 5, physicalId: "1:5" }, look)).toBe(false);
    expect(await sameFileIdentity({ dev: 2, ino: ROUNDING }, FIRST, look)).toBe(false);
    expect(looks).toEqual([]);
  });

  it("throws the exact look's own fault instead of answering mismatch, and never trusts rounded Numbers without the exact id", async () => {
    const fault = Object.assign(new Error("input/output error"), { code: "EIO" });
    await expect(sameFileIdentity({ dev: 1, ino: ROUNDING }, FIRST, async () => { throw fault; })).rejects.toBe(fault);
    expect(await sameFileIdentity({ dev: 1, ino: ROUNDING }, { dev: 1, ino: ROUNDING, physicalId: "1:other" }, async () => SECOND_EXACT)).toBe(false);
  });
});

describe("passesPostOpenChecks binds the canonical leaf by exact identity", () => {
  let dir = "";
  let leaf = "";
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), "confined-exact-")));
    leaf = path.join(dir, "leaf.bin");
    await writeFile(leaf, "bytes");
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  /** The canonical leaf's lstat, answered as a rounding id for a Number look and as `exact` for a bigint look. */
  function presentRoundingLeaf(exact: { dev: bigint; ino: bigint }) {
    const real = metadata.lstat;
    return spyOn(metadata, "lstat").mockImplementation((async (target: string, options?: { bigint?: boolean }) => {
      if (target !== leaf) return real(target as never, options as never);
      const base = await real(target as never);
      return options?.bigint === true ? { ...(await real(target as never, { bigint: true })), ...exact } : Object.assign(Object.create(Object.getPrototypeOf(base)), base, { dev: 1, ino: ROUNDING });
    }) as never);
  }

  it("rejects a canonical leaf whose rounded id matches the handle's but whose exact id is another file's", async () => {
    const lstat = presentRoundingLeaf(SECOND_EXACT);
    try {
      expect(await passesPostOpenChecks(leaf, dir, leaf, FIRST)).toBeNull();
    } finally { lstat.mockRestore(); }
  });

  it("accepts it when the exact ids are the same file", async () => {
    const lstat = presentRoundingLeaf({ dev: 1n, ino: 2n ** 53n });
    try {
      expect(await passesPostOpenChecks(leaf, dir, leaf, FIRST)).not.toBeNull();
    } finally { lstat.mockRestore(); }
  });
});

describe("retained inventory reads and the durable companion check keep the exact identity", () => {
  let dir = "";
  beforeEach(async () => { dir = await realpath(await mkdtemp(path.join(tmpdir(), "confined-exact-held-"))); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("holds the exact physicalId the handle reported, and serves the held bytes after the same checks", async () => {
    const leaf = path.join(dir, "record.json");
    await writeFile(leaf, "held-bytes");
    const holder = scannedLeafBytes();
    const observed = await observeInventoryLeaf(dir, leaf, dir, { into: holder, maxBytes: 1024 });
    const exact = await stat(leaf, { bigint: true });
    expect(observed).toMatchObject({ kind: "confirmed", physicalId: `${exact.dev}:${exact.ino}` });
    expect(holder.heldFor(dir, leaf, dir, 1024)).toMatchObject({ physicalId: `${exact.dev}:${exact.ino}` });
    expect(await readDurableOperationLeafBuffer(dir, leaf, dir, 1024, holder)).toEqual({ kind: "ok", body: Buffer.from("held-bytes") });
  });

  it("accepts the reserved companion alias that is a legitimate hard link, and refuses a foreign file at that name", async () => {
    const leaf = path.join(dir, "linked.json");
    await writeFile(leaf, "bytes");
    await link(leaf, durableTempPath(leaf));
    expect(await readDurableOperationLeafBuffer(dir, leaf, dir, 1024)).toEqual({ kind: "ok", body: Buffer.from("bytes") });
    const foreign = path.join(dir, "foreign.json");
    await writeFile(foreign, "bytes");
    await writeFile(durableTempPath(foreign), "bytes");
    expect(await readDurableOperationLeafBuffer(dir, foreign, dir, 1024)).toEqual({ kind: "unavailable" });
  });
});

describe("readConfinedPageOutcome: an exact-identity fault is unreadable, a different file is absent", () => {
  let dir = "";
  let page = "";
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(tmpdir(), "confined-exact-page-")));
    page = path.join(dir, "page.md");
    await writeFile(page, "body");
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  /**
   * Make the page present a rounding id to both the open handle's Number stat and the path's Number stat, with `look`
   * answering the path's bigint stat; the handle's own bigint fstat stays real, so the id compared is the true one.
   */
  function roundingPage(look: (real: { dev: bigint; ino: bigint }) => Promise<{ dev: bigint; ino: bigint }>) {
    const realOpen = noFollow.openRegularNoFollow;
    const realStat = metadata.stat;
    const open = spyOn(noFollow, "openRegularNoFollow").mockImplementation((async (...args: Parameters<typeof realOpen>) => {
      const opened = await realOpen(...args);
      return { ...opened, stat: Object.assign(Object.create(Object.getPrototypeOf(opened.stat)), opened.stat, { ino: ROUNDING }) };
    }) as never);
    const stat = spyOn(metadata, "stat").mockImplementation((async (target: string, options?: { bigint?: boolean }) => {
      if (target !== page) return realStat(target as never, options as never);
      if (options?.bigint === true) return look(await realStat(target as never, { bigint: true }) as never);
      return Object.assign(Object.create(Object.getPrototypeOf(await realStat(target as never))), await realStat(target as never), { ino: ROUNDING });
    }) as never);
    return () => { open.mockRestore(); stat.mockRestore(); };
  }

  it("reports unreadable (with the cause) when the exact look faults with EIO, not absent", async () => {
    const fault = Object.assign(new Error("input/output error"), { code: "EIO" });
    const restore = roundingPage(async () => { throw fault; });
    try {
      expect(await readConfinedPageOutcome(page, dir)).toMatchObject({ kind: "unreadable", cause: fault });
    } finally { restore(); }
  });

  it("reports absent when the exact look names a different file, and ok when it names the same one", async () => {
    let restore = roundingPage(async (real) => ({ dev: real.dev, ino: real.ino + 1n }));
    try {
      expect(await readConfinedPageOutcome(page, dir)).toMatchObject({ kind: "absent" });
    } finally { restore(); }
    restore = roundingPage(async (real) => real);
    try {
      expect(await readConfinedPageOutcome(page, dir)).toMatchObject({ kind: "ok", body: "body" });
    } finally { restore(); }
  });
});
