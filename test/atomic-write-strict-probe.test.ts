/**
 * @file test/atomic-write-strict-probe.test.ts
 * @description The Windows capability probe must run only on a destination that confinement already accepted,
 * and must never remember a verdict. The Windows-like runtime is simulated (no no-follow flags, platform win32);
 * a POSIX kernel refuses to open a directory read-write, so every probe really fails here and each attempt is
 * counted through a recording wrapper around the real `open`, which proves WHERE and HOW OFTEN it probed (the
 * no-memory case injects its failure so it holds on a host where the probe would really succeed).
 * The exact-identity rules are checked on their own units. Not a Windows runner.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { lstat, mkdir, readdir, readFile, realpath, symlink } from "node:fs/promises";
import { constants as realConstants } from "node:fs";
import path from "node:path";
import { assertCurrentParent } from "../src/utils/atomic-write-durability.js";
import { DirectorySyncScope } from "../src/utils/directory-sync-scope.js";
import { AtomicWriteStrictDurabilityUnsupportedError, atomicWrite } from "../src/utils/atomic-write.js";
import { missingFlagsFs, setNoFollowFlagsMissing } from "./fixtures/missing-nofollow-flags.js";
import { useTempRoot } from "./fixtures/temp-root.js";

const realFsPromises = { ...(await import("fs/promises")) };
const readWriteOpens: string[] = [];
/** While set, every read-write directory open fails deterministically, whatever the host would answer. */
const inject = { directoryOpenFailure: false, failureCode: "ENOTSUP" };
vi.mock("node:fs", () => missingFlagsFs());
vi.mock("fs/promises", () => ({
  ...realFsPromises,
  open: ((file: string, flags?: number, ...rest: unknown[]) => {
    if (flags === realConstants.O_RDWR) {
      readWriteOpens.push(path.resolve(String(file)));
      if (inject.directoryOpenFailure) throw Object.assign(new Error("injected directory open failure"), { code: inject.failureCode, syscall: "open" });
    }
    return (realFsPromises.open as (...all: unknown[]) => unknown)(file, flags, ...rest);
  }) as typeof realFsPromises.open,
}));

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
/** The host's own platform, captured before `beforeEach` forces `win32` (afterwards `process.platform` always reads win32). */
const NATIVE_PLATFORM: NodeJS.Platform = process.platform;
const root = useTempRoot();
beforeEach(() => {
  readWriteOpens.length = 0;
  inject.directoryOpenFailure = false;
  inject.failureCode = "ENOTSUP";
  setNoFollowFlagsMissing(true);
  Object.defineProperty(process, "platform", { value: "win32" });
});
afterEach(() => {
  setNoFollowFlagsMissing(false);
  Object.defineProperty(process, "platform", realPlatform);
});

describe("the capability probe on a Windows-like runtime", () => {
  it("never probes a path that confinement refused (a link ancestor or an escape)", async () => {
    const outside = path.join(root.dir, "outside");
    const project = path.join(root.dir, "project");
    await mkdir(outside); await mkdir(project);
    // A real link on every host: a junction on Windows needs no symlink privilege.
    await symlink(outside, path.join(project, "alias"), process.platform === "win32" ? "junction" : "dir");
    const through = atomicWrite(path.join(project, "alias", "record"), "x", { confineRoot: project, exactParent: true, strictDurability: true });
    const failure = await through.then(() => null, (error: Error) => error);
    expect(failure).not.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect(failure?.message).toMatch(/redirect|escapes|symlink/);
    const escape = atomicWrite(path.join(outside, "record"), "x", { confineRoot: project, exactParent: true, strictDurability: true });
    await expect(escape).rejects.not.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect(readWriteOpens).toEqual([]);
    expect(await readdir(outside)).toEqual([]);
  });

  it("probes the canonical root when the lexical project root is a link and the records directory is missing", async () => {
    const actualRoot = path.join(root.dir, "actual-root");
    const linkedRoot = path.join(root.dir, "linked-root");
    await mkdir(actualRoot);
    await symlink(actualRoot, linkedRoot, process.platform === "win32" ? "junction" : "dir");
    const target = path.join(linkedRoot, "records", "record");
    const failure = await atomicWrite(target, "x", { confineRoot: linkedRoot, exactParent: true, strictDurability: true, createOnly: true })
      .then(() => null, (error: Error) => error);
    // The probe ran on the root confinement already proved canonical, never on the link spelling.
    const canonicalRoot = await realpath(actualRoot);
    // beforeEach forces process.platform to win32, so the host's own platform is the captured one.
    if (NATIVE_PLATFORM !== "win32") {
      // A POSIX kernel refuses the read-write directory open (see the header): exactly the one probe, on the canonical root.
      expect(readWriteOpens).toEqual([canonicalRoot]);
      expect(String((failure as { cause?: Error } | null)?.cause?.message ?? failure?.message ?? "")).not.toMatch(/redirected/);
      return;
    }
    // Native Windows opens the directory, so the write really happens (CI job 157044429236: the canonical root, the
    // canonical `records`, the root and `records` again for the syncs, and the deterministic create-only temp
    // `record.tmp`, which the code opens at the spelling it was given: linked-root\records\record.tmp, 8.3 short names included).
    expect(failure).toBeNull();
    expect(await readFile(path.join(actualRoot, "records", "record"), "utf8")).toBe("x");
    const canonicalRecords = await realpath(path.join(actualRoot, "records"));
    const [tempOpens, directoryOpens] = [readWriteOpens.filter((opened) => path.basename(opened) === "record.tmp"), readWriteOpens.filter((opened) => path.basename(opened) !== "record.tmp")];
    // Only the temp FILE is set aside, by its exact name; every other open, `records` included, is a canonical directory.
    expect(directoryOpens).toContain(canonicalRoot);
    expect(directoryOpens).toContain(canonicalRecords);
    expect(directoryOpens.filter((opened) => opened !== canonicalRoot && opened !== canonicalRecords)).toEqual([]);
    // The one temp open names the same directory as the canonical `records` once resolved.
    expect(tempOpens).toHaveLength(1);
    expect(await realpath(path.dirname(tempOpens[0]!))).toBe(canonicalRecords);
  });

  it("still refuses a records directory that is itself a link inside the root", async () => {
    const project = path.join(root.dir, "project");
    const elsewhere = path.join(root.dir, "elsewhere");
    await mkdir(project); await mkdir(elsewhere);
    await symlink(elsewhere, path.join(project, "records"), process.platform === "win32" ? "junction" : "dir");
    const failure = await atomicWrite(path.join(project, "records", "record"), "x", { confineRoot: project, exactParent: true, strictDurability: true })
      .then(() => null, (error: Error) => error);
    expect(failure).not.toBeNull();
    expect(failure).not.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it("remembers no verdict: every write probes its own directory afresh, even after a failure", async () => {
    // The failure is injected, so the outcome is the same on every host: a remembered failure would skip the
    // later opens, and the recorded attempts would be fewer than the writes.
    inject.directoryOpenFailure = true;
    const first = path.join(root.dir, "a");
    const second = path.join(root.dir, "b");
    await mkdir(first); await mkdir(second);
    for (const dir of [first, second, first]) {
      await expect(atomicWrite(path.join(dir, "record"), "x", { confineRoot: root.dir, strictDurability: true }))
        .rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    }
    expect(readWriteOpens).toEqual([first, second, first]);
  });
});

describe("a real permission denial is not reported as missing support", () => {
  it("rethrows an access denial on opening the directory as itself, and still fails closed", async () => {
    const dir = path.join(root.dir, "denied");
    await mkdir(dir);
    inject.directoryOpenFailure = true;
    for (const code of ["EACCES", "EPERM"]) {
      inject.failureCode = code;
      const failure = await atomicWrite(path.join(dir, "record"), "x", { confineRoot: root.dir, strictDurability: true })
        .then(() => null, (error: Error) => error);
      expect(failure).not.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
      expect(failure).toMatchObject({ code, syscall: "open" });
    }
    expect(await readdir(dir)).toEqual([]);
  });

  it("still reports an unsupported mechanism (not a denial) as the typed unsupported error", async () => {
    const dir = path.join(root.dir, "unsupported");
    await mkdir(dir);
    inject.directoryOpenFailure = true; // ENOTSUP, EINVAL-like: no strict mechanism
    const failure = await atomicWrite(path.join(dir, "record"), "x", { confineRoot: root.dir, strictDurability: true })
      .then(() => null, (error: Error) => error);
    expect(failure).toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect((failure as { cause?: { code?: string } }).cause).toMatchObject({ code: "ENOTSUP" });
  });
});

describe("exact identity", () => {
  it("separates scope identities whose rounded numeric ids collide", () => {
    const scope = new DirectorySyncScope(root.dir);
    const identity = (exact: string) => ({ realDir: root.dir, dev: 1, ino: 2 ** 53, exact });
    scope.anchor([identity("1:9007199254740993")]);
    expect(scope.isAnchored([identity("1:9007199254740993")])).toBe(true);
    expect(scope.isAnchored([identity("1:9007199254740992")])).toBe(false);
  });

  it("rechecks a parent binding by its exact bigint id as well as the numeric one", async () => {
    const dir = path.join(root.dir, "bound");
    await mkdir(dir);
    const stat = await lstat(dir, { bigint: true });
    const base = { dir, lexicalRoot: root.dir, realRoot: await realpath(root.dir), realDir: await realpath(dir), dev: Number(stat.dev), ino: Number(stat.ino) };
    await expect(assertCurrentParent({ ...base, exact: { dev: stat.dev, ino: stat.ino } })).resolves.toBeUndefined();
    await expect(assertCurrentParent({ ...base, exact: { dev: stat.dev, ino: stat.ino + 1n } })).rejects.toThrow(/changed while writing/);
  });
});
