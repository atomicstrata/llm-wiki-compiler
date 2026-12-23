/**
 * @file test/atomic-write-strict-unsupported-platform.test.ts
 * @description Strict atomic writes need either no-follow directory handles (POSIX) or, on Windows, a directory
 * that can be opened read-write and synced (probed per volume). A platform with NEITHER capability must refuse
 * every strict entrypoint BEFORE any filesystem effect, while ordinary best-effort paths keep working. These
 * tests simulate such a platform (no-follow flags missing and a non-Windows platform; not a Windows runner), and
 * a control checks the real runtime: it publishes where a capability exists and refuses where none does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AtomicWriteStrictDurabilityUnsupportedError,
  atomicStreamCreateOnlyDurable,
  atomicWrite,
  atomicWriteNoReplace,
  atomicWriteNoReplaceDurable,
  atomicWriteStreamed,
} from "../src/utils/atomic-write.js";
import { useTempRoot } from "./fixtures/temp-root.js";

// Copy the real module first: vi.mock patches it in place, so a later read would see the mock.
const realFs = { ...(await import("node:fs")) };
const nativeNoFollow = realFs.constants.O_NOFOLLOW;
const nativeDirectory = realFs.constants.O_DIRECTORY;
// Bun keeps a module mock for the process, so the flags vanish only while a test opts in.
let simulateMissingFlags = false;
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
const runtimeSupportsStrict = Boolean(nativeNoFollow && nativeDirectory) || process.platform === "win32";

vi.mock("node:fs", () => {
  const constants = { ...realFs.constants };
  Object.defineProperties(constants, {
    O_NOFOLLOW: { enumerable: true, get: () => (simulateMissingFlags ? undefined : nativeNoFollow) },
    O_DIRECTORY: { enumerable: true, get: () => (simulateMissingFlags ? undefined : nativeDirectory) },
  });
  return { ...realFs, constants };
});

const SENTINEL = "sentinel-bytes-must-survive";
const root = useTempRoot();
// A platform with neither capability: no no-follow flags, and not Windows (which has the portable binding).
beforeEach(() => { simulateMissingFlags = true; Object.defineProperty(process, "platform", { value: "linux" }); });
afterEach(() => { simulateMissingFlags = false; Object.defineProperty(process, "platform", realPlatform); });

const missingParent = () => path.join(root.dir, "never-created", "nested");
/** Absence must be a real ENOENT, never any other stat failure. */
async function expectAbsent(target: string): Promise<void> {
  await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
}

type StrictCall = (file: string, produced: () => void) => Promise<unknown>;
const STRICT_ENTRYPOINTS: Record<string, StrictCall> = {
  "atomicWrite strictDurability": (file) => atomicWrite(file, "x", { confineRoot: root.dir, strictDurability: true }),
  "atomicWrite createOnly": (file) => atomicWrite(file, "x", { confineRoot: root.dir, createOnly: true }),
  "atomicWriteStreamed strictDurability": (file, produced) =>
    atomicWriteStreamed(file, async () => { produced(); }, { confineRoot: root.dir, strictDurability: true }),
  "atomicWriteNoReplaceDurable": (file) => atomicWriteNoReplaceDurable(file, "x", { confineRoot: root.dir }),
  "atomicStreamCreateOnlyDurable": (file, produced) =>
    atomicStreamCreateOnlyDurable(path.dirname(file), path.basename(file), async () => { produced(); return 0; }, { confineRoot: root.dir }),
};

describe("strict atomic writes without no-follow directory support", () => {
  for (const [name, call] of Object.entries(STRICT_ENTRYPOINTS)) {
    it(`${name} refuses before creating a parent, temp, destination or producer effect`, async () => {
      const file = path.join(missingParent(), "record");
      let producerRuns = 0;
      await expect(call(file, () => { producerRuns += 1; })).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
      expect(producerRuns).toBe(0);
      await expectAbsent(path.dirname(missingParent()));
    });

    it(`${name} leaves an existing parent and a sentinel destination untouched`, async () => {
      const parent = path.join(root.dir, "existing");
      const destination = path.join(parent, "record");
      await mkdir(parent);
      await writeFile(destination, SENTINEL);
      const before = await readdir(parent);
      await expect(call(destination, () => {})).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
      expect(await readdir(parent)).toEqual(before);
      expect(await readFile(destination, "utf8")).toBe(SENTINEL);
    });
  }

  it("keeps ordinary best-effort and non-durable writes working", async () => {
    const dir = path.join(root.dir, "ordinary");
    await atomicWrite(path.join(dir, "plain"), "a", { confineRoot: root.dir });
    await atomicWrite(path.join(dir, "durable"), "b", { confineRoot: root.dir, durable: true });
    await atomicWriteNoReplace(path.join(dir, "noreplace"), "c", { confineRoot: root.dir });
    await atomicWriteStreamed(path.join(dir, "streamed"), async (h) => { await h.writeFile("d"); }, { confineRoot: root.dir, durable: true });
    const read = (name: string) => readFile(path.join(dir, name), "utf8");
    expect([await read("plain"), await read("durable"), await read("noreplace"), await read("streamed")]).toEqual(["a", "b", "c", "d"]);
  });

  it("probes a Windows-like runtime: refuses, with the probe's cause, where directories cannot be opened read-write", async () => {
    Object.defineProperty(process, "platform", { value: "win32" }); // no flags (simulated) and Windows: the portable probe runs
    const file = path.join(root.dir, "probe", "record");
    await mkdir(path.dirname(file));
    const attempt = atomicWrite(file, "x", { confineRoot: root.dir, strictDurability: true });
    if (realPlatform.value === "win32") {
      await expect(attempt).resolves.toBeUndefined(); // the real Windows probe succeeds: strict writes are supported
      return;
    }
    // A POSIX kernel refuses to open a directory read-write, so the probe finds no mechanism and nothing is written.
    const failure = await attempt.then(() => null, (error: Error) => error);
    expect(failure).toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect((failure as { cause?: NodeJS.ErrnoException }).cause).toMatchObject({ code: expect.stringMatching(/^(EISDIR|EPERM|EACCES)$/) });
    expect(await readdir(path.dirname(file))).toEqual([]);
  });

  it("follows the real capability: publishes where a strict mechanism exists, refuses typed where none does", async () => {
    simulateMissingFlags = false; // exercise the REAL, unmocked runtime
    Object.defineProperty(process, "platform", realPlatform);
    const dir = path.join(root.dir, "native");
    if (runtimeSupportsStrict) {
      await atomicWrite(path.join(dir, "strict"), "s", { confineRoot: root.dir, strictDurability: true });
      await atomicWriteNoReplaceDurable(path.join(dir, "create"), "c", { confineRoot: root.dir });
      expect(await readFile(path.join(dir, "strict"), "utf8")).toBe("s");
      expect(await readFile(path.join(dir, "create"), "utf8")).toBe("c");
      return;
    }
    for (const call of Object.values(STRICT_ENTRYPOINTS)) {
      await expect(call(path.join(dir, "record"), () => {})).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    }
    await expectAbsent(dir);
  });
});
