/**
 * @file test/atomic-write-zero-file-id.test.ts
 * @description A volume that reports no file id (`ino === 0n`, Microsoft: file IDs are file-system specific, see
 * BY_HANDLE_FILE_INFORMATION) must never be accepted as an identity, even when the pathname and the handle report
 * the same zero. The portable (Windows) directory sync and leaf open must refuse BEFORE opening anything, and the
 * strict preflight must refuse with its typed error before creating anything. The Windows-like runtime is simulated
 * (no no-follow flags, platform win32) and every read-write open is counted through a recording wrapper around
 * the real `open`; each refusal has a control proving the same call DOES open when the id is nonzero, so a
 * POSIX kernel refusing a read-write directory open cannot make an assertion vacuous. Not a Windows runner.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import fs from "node:fs";
import { lstat, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { openLeafForSync, syncPortableDirectory } from "../src/utils/atomic-write-durability.js";
import { AtomicWriteStrictDurabilityUnsupportedError, atomicWrite } from "../src/utils/atomic-write.js";
import { recordReadWriteOpens } from "./fixtures/read-write-open-recorder.js";
import { missingFlagsFs, setNoFollowFlagsMissing } from "./fixtures/missing-nofollow-flags.js";
import { useTempRoot } from "./fixtures/temp-root.js";

const realFsPromises = { ...(await import("fs/promises")) };
const readWriteOpens: string[] = [];
vi.mock("node:fs", () => missingFlagsFs());
vi.mock("fs/promises", () => ({
  ...realFsPromises,
  open: recordReadWriteOpens(realFsPromises.open, readWriteOpens),
}));

const realLstatSync = fs.lstatSync;
const root = useTempRoot();

/** Report `ino === 0n` on every exact (bigint) path observation: the volume has no file id. */
function reportZeroFileIds(): void {
  Reflect.set(fs, "lstatSync", new Proxy(realLstatSync, {
    apply(target, self, args: [string, { bigint?: boolean }?]) {
      const stats = Reflect.apply(target, self, args);
      if (stats && args[1]?.bigint) stats.ino = 0n;
      return stats;
    },
  }));
}

beforeEach(() => { readWriteOpens.length = 0; setNoFollowFlagsMissing(true, "win32"); });
afterEach(() => { setNoFollowFlagsMissing(false); Reflect.set(fs, "lstatSync", realLstatSync); });

describe("a volume without file ids is refused before anything is opened", () => {
  it("syncPortableDirectory refuses an expected zero id even when the pathname reports the same zero", async () => {
    const exact = await lstat(root.dir, { bigint: true });
    // Control: a real nonzero identity reaches the read-write open (a POSIX kernel then refuses it, which is fine).
    await syncPortableDirectory(root.dir, { dev: exact.dev, ino: exact.ino }).catch(() => undefined);
    expect(readWriteOpens).toEqual([path.resolve(root.dir)]);
    readWriteOpens.length = 0;
    reportZeroFileIds();
    await expect(syncPortableDirectory(root.dir, { dev: exact.dev, ino: 0n })).rejects.toThrow(/file id|identity/);
    expect(readWriteOpens).toEqual([]);
  });

  it("openLeafForSync refuses a file whose pathname reports a zero id, before opening it", async () => {
    const file = path.join(root.dir, "leaf");
    await writeFile(file, "x");
    // Control: the same file opens normally while its id is nonzero.
    await (await openLeafForSync(file)).close();
    expect(readWriteOpens).toEqual([path.resolve(file)]);
    readWriteOpens.length = 0;
    reportZeroFileIds();
    await expect(openLeafForSync(file)).rejects.toThrow(/file id|identity/);
    expect(readWriteOpens).toEqual([]);
  });

  it("the strict preflight refuses with its typed error and creates nothing and opens nothing", async () => {
    const target = path.join(root.dir, "never-created", "nested", "record");
    const before = await readdir(root.dir);
    reportZeroFileIds();
    const failure = await atomicWrite(target, "x", { confineRoot: root.dir, strictDurability: true }).then(() => null, (error: Error) => error);
    expect(failure).toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect(readWriteOpens).toEqual([]);
    expect(await readdir(root.dir)).toEqual(before);
  });
});
