/**
 * @file test/utils/exact-identity-consumers.test.ts
 * @description Three consumers must decide "the same file" from exact identity where Number ids can round (NTFS file ids
 * above 2^53): the pin-recovery parent binding, the key's reserved-companion check, and the planned-bytes "not replaced
 * since verification" check. Each case builds two different exact ids that share one Number identity on any host.
 *
 * - isPlannedParent compares the binding's exact bigint identity when it has one, and still fails closed on an
 *   unrepresentable directory id when it has none.
 * - healthyKeyLinks accepts the companion alias only when its exact id is the key's; a faulting exact look is not proof.
 * - deleteStagedLeaf (planned-bytes) refuses to unlink a staged object whose exact id is not the verified handle's.
 */
import { createHash } from "node:crypto";
import * as fsp from "node:fs/promises";
import { lstat, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { isPlannedParent } from "../../src/indexed/pin-recovery.js";
import * as confinedRead from "../../src/utils/confined-read.js";
import { healthyKeyLinks } from "../../src/utils/key-leaf-health.js";
import { deleteStagedLeaf } from "../../src/utils/planned-bytes.js";
import * as presence from "../../src/utils/fs-presence.js";

const ROUNDING = Number(2n ** 53n);
const EXACT_A = 2n ** 53n;
const EXACT_B = 2n ** 53n + 1n;

describe("isPlannedParent", () => {
  const binding = (extra: object) => ({ dir: "d", lexicalRoot: "r", realRoot: "r", realDir: "d", dev: 1, ino: ROUNDING, ...extra }) as never;
  const stamp = (ino: bigint) => ({ dev: 1n, ino }) as never;

  it("accepts the parent whose exact identity is the stamp's, and refuses a different exact id behind the same Number", () => {
    const parent = binding({ exact: { dev: 1n, ino: EXACT_B } });
    expect([isPlannedParent(parent, stamp(EXACT_B)), isPlannedParent(parent, stamp(EXACT_A))]).toEqual([true, false]);
  });

  it("without an exact identity compares the numeric one and fails closed on an unrepresentable directory id", () => {
    expect(isPlannedParent(binding({ ino: 7 }), stamp(7n))).toBe(true);
    expect(isPlannedParent(binding({ ino: 7 }), stamp(8n))).toBe(false);
    expect(isPlannedParent(binding({}), stamp(EXACT_A))).toBe(false);
  });
});

describe("with a file whose Number id rounds", () => {
  let dir = "";
  beforeEach(async () => { dir = await realpath(await mkdtemp(path.join(tmpdir(), "exact-consumers-"))); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  /** `file` looks like a rounding id to a Number lstat and like `exact` to a bigint lstat (or the bigint look faults). */
  async function roundingLstat(file: string, exact: { dev: bigint; ino: bigint } | Error) {
    const real = fsp.lstat;
    const realStats = await real(file);
    const realBig = await real(file, { bigint: true });
    return spyOn(fsp, "lstat").mockImplementation((async (target: string, options?: { bigint?: boolean }) => {
      if (target !== file) return real(target as never, options as never);
      if (options?.bigint !== true) return Object.assign(Object.create(Object.getPrototypeOf(realStats)), realStats, { dev: 1, ino: ROUNDING });
      if (exact instanceof Error) throw exact;
      return Object.assign(Object.create(Object.getPrototypeOf(realBig)), realBig, exact);
    }) as never);
  }

  describe("healthyKeyLinks", () => {
    const opened = { nlink: 2, dev: 1, ino: ROUNDING, physicalId: `1:${EXACT_A}` } as never;

    it("accepts the companion that is the same exact file, and refuses a different exact id or a faulting look", async () => {
      const alias = path.join(dir, "key.tmp");
      await writeFile(alias, "k");
      for (const [exact, expected] of [[{ dev: 1n, ino: EXACT_A }, true], [{ dev: 1n, ino: EXACT_B }, false], [Object.assign(new Error("io"), { code: "EIO" }), false]] as const) {
        const look = await roundingLstat(alias, exact);
        try {
          expect(await healthyKeyLinks(opened, alias)).toBe(expected);
        } finally { look.mockRestore(); }
      }
    });
  });

  describe("deleteStagedLeaf", () => {
    const BODY = "staged bytes";
    const plan = { logicalPath: "wiki/x.md", byteCount: BODY.length, digest: createHash("sha256").update(BODY).digest("hex") };

    /** The verified open reports a rounding id with `physicalId`; the path look reports the same rounding Number. */
    async function stagedOpenReporting(file: string, physicalId: string) {
      const realOpen = confinedRead.openConfinedLeaf;
      const forged = await stat(file);
      const open = spyOn(confinedRead, "openConfinedLeaf").mockImplementation((async (...args: Parameters<typeof realOpen>) => {
        const opened = await realOpen(...args);
        return opened.kind === "confirmed" ? { ...opened, dev: 1, ino: ROUNDING, physicalId } : opened;
      }) as never);
      const look = spyOn(presence, "lstatLeaf").mockImplementation((async () => ({ kind: "present", stats: Object.assign(Object.create(Object.getPrototypeOf(forged)), forged, { dev: 1, ino: ROUNDING }) })) as never);
      return () => { open.mockRestore(); look.mockRestore(); };
    }

    const run = (file: string) => deleteStagedLeaf({ root: dir, file, expectedDir: dir, originalDir: dir, plan, label: "staged", maxBytes: 1024 });

    it("refuses to unlink when the path's exact id is another file's, and unlinks when it is the verified one's", async () => {
      const file = path.join(dir, "staged");
      await writeFile(file, BODY);
      const real = await lstat(file, { bigint: true });
      let restore = await stagedOpenReporting(file, "1:not-this-file");
      try {
        await expect(run(file)).rejects.toThrow(/replaced after verification/);
      } finally { restore(); }
      expect(await fsp.readFile(file, "utf8")).toBe(BODY);
      restore = await stagedOpenReporting(file, `${real.dev}:${real.ino}`);
      try {
        await run(file);
      } finally { restore(); }
      await expect(lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });
});
