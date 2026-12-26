/** Missing native no-follow support must not permit symlink reads or appends. */
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { appendFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readCappedNoFollow } from "../src/utils/confined-read.js";
import { openGraphFileAppend } from "../src/utils/jsonl-store.js";

// Exercise the unavailable-capability branch with real files; this is not a Windows runner.
// Copy the real modules first: vi.mock patches them in place, so a later read would see the mock.
const realFs = { ...(await import("node:fs")) };
const realFsPromises = { ...(await import("fs/promises")) };

// Bun keeps a module mock for the rest of the process, so the missing flags are simulated only while one of this
// file's tests runs; otherwise the getters return the native values saved here before any simulation.
const NATIVE_FLAGS = { O_NOFOLLOW: realFs.constants.O_NOFOLLOW, O_NONBLOCK: realFs.constants.O_NONBLOCK, O_DIRECTORY: realFs.constants.O_DIRECTORY };
let simulateMissingFlags = false;

vi.mock("node:fs", () => {
  const fs = realFs;
  const constants = { ...fs.constants };
  for (const name of Object.keys(NATIVE_FLAGS) as (keyof typeof NATIVE_FLAGS)[]) {
    Object.defineProperty(constants, name, { enumerable: true, get: () => (simulateMissingFlags ? undefined : NATIVE_FLAGS[name]) });
  }
  return { ...fs, constants };
});

const race = {
  beforeOpen: undefined as (() => Promise<void>) | undefined,
  afterOpen: undefined as ((handle: FileHandle) => Promise<void>) | undefined,
};
vi.mock("fs/promises", async () => {
  const fs = realFsPromises;
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    const hook = race.beforeOpen;
    race.beforeOpen = undefined;
    await hook?.();
    const handle = await fs.open(...args);
    const after = race.afterOpen;
    race.afterOpen = undefined;
    try { await after?.(handle); } catch (err) { await handle.close(); throw err; }
    return handle;
  } };
});

let root: string;
beforeEach(async () => {
  simulateMissingFlags = true;
  race.beforeOpen = undefined;
  race.afterOpen = undefined;
  root = await mkdtemp(path.join(tmpdir(), "portable-nofollow-"));
});
// Restore the native flags and clear the race hooks before cleanup, so a failing cleanup cannot leak them.
afterEach(async () => {
  simulateMissingFlags = false;
  race.beforeOpen = undefined;
  race.afterOpen = undefined;
  await rm(root, { recursive: true, force: true });
});

/** Exercise the store consumer, closing its handle even when a guard is missing. */
async function append(file: string): Promise<void> {
  const handle = await openGraphFileAppend(file, (message) => new Error(message));
  try { await handle.writeFile("entry\n"); } finally { await handle.close(); }
}

/** What was really planted at a leaf, so a rejection is only counted against a link that exists. */
interface PlantedLink {
  kind: "file-symlink" | "junction";
  /** A file whose bytes must stay unchanged (the link's target, or a sentinel inside the junction's directory). */
  protectedFile: string;
  protectedBytes: string;
}

/** Whether this host may create file symlinks (always true off Windows; Windows needs a privilege). */
let probes = 0;
async function canCreateFileSymlinks(): Promise<boolean> {
  const probe = path.join(root, `probe-target-${probes}`);
  await writeFile(probe, "probe");
  try {
    await symlink(probe, path.join(root, `probe-link-${probes++}`), "file");
    return true;
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
}

/**
 * Plant a real link at `link`: a file symlink wherever the host permits it (a hosted runner must exercise
 * these), and a real directory junction holding a sentinel file where Windows lacks the privilege. The planted
 * object is asserted to be a link before the caller counts any rejection against it.
 */
async function plantLink(link: string, targetBytes: string): Promise<PlantedLink> {
  const sentinelDirectory = `${link}-directory`;
  const fileTarget = `${link}-target`;
  const fileLinks = await canCreateFileSymlinks();
  if (fileLinks) {
    await writeFile(fileTarget, targetBytes);
    await symlink(fileTarget, link, "file");
  } else {
    await mkdir(sentinelDirectory);
    await writeFile(path.join(sentinelDirectory, "sentinel"), targetBytes);
    await symlink(sentinelDirectory, link, "junction");
  }
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  return fileLinks
    ? { kind: "file-symlink", protectedFile: fileTarget, protectedBytes: targetBytes }
    : { kind: "junction", protectedFile: path.join(sentinelDirectory, "sentinel"), protectedBytes: targetBytes };
}

/** Plant a link to something that does not exist (a dangling link): a file symlink, or a junction to a missing directory. */
async function plantDanglingLink(link: string, missing: string): Promise<PlantedLink["kind"]> {
  const fileLinks = await canCreateFileSymlinks();
  await expect(lstat(missing)).rejects.toMatchObject({ code: "ENOENT" });
  await symlink(missing, link, fileLinks ? "file" : "junction");
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  await expect(lstat(missing)).rejects.toMatchObject({ code: "ENOENT" }); // dangling for real: nothing exists at the target
  return fileLinks ? "file-symlink" : "junction";
}

/**
 * Arm one race hook so that a FAILED setup is never mistaken for the protection under test: the hook swallows
 * its own failure (recorded here) and lets the production code carry on, and every test asserts the hook ran.
 */
function armRace(slot: "beforeOpen" | "afterOpen", action: (handle: FileHandle) => Promise<unknown>): { ran: boolean; failure?: unknown } {
  const state: { ran: boolean; failure?: unknown } = { ran: false };
  race[slot] = async (handle?: FileHandle) => {
    try { await action(handle!); state.ran = true; } catch (error) { state.failure = error; }
  };
  return state;
}

/** Append at `file` while a race hook acts, requiring the hook to have really run and the append to be refused. */
async function expectRefusedAfterRace(file: string, hook: { ran: boolean; failure?: unknown }): Promise<void> {
  const failure = await append(file).then(() => null, (error: Error) => error);
  expectRaceRan(hook);
  expect(failure).toBeInstanceOf(Error);
}

/** The hook completed and the setup it performed really happened. */
function expectRaceRan(state: { ran: boolean; failure?: unknown }): void {
  expect(state.failure).toBeUndefined();
  expect(state.ran).toBe(true);
}

it("refuses a link read leaf when the native flag is unavailable, leaving its target untouched", async () => {
  const link = path.join(root, "link");
  const planted = await plantLink(link, "must not read");
  expect(await readCappedNoFollow(link, 1024)).toEqual({ kind: "unavailable" });
  expect(await readFile(planted.protectedFile, "utf8")).toBe(planted.protectedBytes);
});

it("refuses append through a link without changing its target", async () => {
  const link = path.join(root, "link");
  const planted = await plantLink(link, "original");
  await expect(append(link)).rejects.toThrow();
  expect(await readFile(planted.protectedFile, "utf8")).toBe(planted.protectedBytes);
});

it("still creates, appends, and reads ordinary files without native no-follow", async () => {
  const file = path.join(root, "ordinary");
  await append(file);
  await append(file);
  expect(await readCappedNoFollow(file, 1024)).toEqual({ kind: "ok", body: "entry\nentry\n" });
  expect(await readdir(root)).toEqual(["ordinary"]); // created by publishing a sibling, which is gone again
  if (process.platform !== "win32") expect((await lstat(file)).mode & 0o600).toBe(0o600); // owner read-write, as the store creates it
  expect(await readCappedNoFollow(path.join(root, "absent"), 1024)).toEqual({ kind: "absent" });
});

it("rejects a different regular file substituted between precheck and open", async () => {
  const file = path.join(root, "leaf");
  const replacement = path.join(root, "replacement");
  await writeFile(file, "original");
  await writeFile(replacement, "untrusted replacement");
  const hook = armRace("beforeOpen", () => rename(replacement, file));
  const result = await readCappedNoFollow(file, 1024);
  expectRaceRan(hook);
  expect(result).toEqual({ kind: "unavailable" });
});

it("never creates an absent append target through a raced-in link", async () => {
  const file = path.join(root, "new-store");
  let planted: PlantedLink | undefined;
  const hook = armRace("beforeOpen", async () => { planted = await plantLink(file, "original"); });
  await expectRefusedAfterRace(file, hook);
  expect(planted).toBeDefined();
  expect(await readFile(planted!.protectedFile, "utf8")).toBe(planted!.protectedBytes);
});

it("does not create an outside file through a raced-in dangling link", async () => {
  const outside = path.join(root, "must-not-exist");
  const file = path.join(root, "new-store");
  let kind: PlantedLink["kind"] | undefined;
  const hook = armRace("beforeOpen", async () => { kind = await plantDanglingLink(file, outside); });
  await expectRefusedAfterRace(file, hook);
  expect(kind).toBeDefined();
  await expect(lstat(outside)).rejects.toMatchObject({ code: "ENOENT" }); // nothing created at the dangling target
  expect((await readdir(root)).filter((name) => name.endsWith(".new"))).toEqual([]); // and no sibling left behind
});

it("requires real file symlinks on hosted runners and reports the link kind exercised locally", async () => {
  const fileLinks = await canCreateFileSymlinks();
  // A hosted runner (CI is set) must exercise real file symlinks, Windows included. A local Windows host without
  // the privilege exercises directory junctions instead: that proves non-link and race rejection for a junction
  // ONLY and says nothing about dangling file-symlink safety, so it is allowed only there and only off CI.
  if (process.env.CI) expect(fileLinks).toBe(true);
  else if (!fileLinks) expect(process.platform).toBe("win32");
  const planted = await plantLink(path.join(root, "kind"), "x");
  expect(planted.kind).toBe(fileLinks ? "file-symlink" : "junction");
});

it("rejects a path replaced after the handle opens", async () => {
  const file = path.join(root, "leaf");
  const replacement = path.join(root, "replacement");
  await writeFile(file, "original");
  await writeFile(replacement, "replacement");
  // Windows cannot rename over a file that is open, but can rename it aside and then put the replacement there.
  const hook = armRace("afterOpen", async () => {
    await rename(file, `${file}.aside`);
    await rename(replacement, file);
  });
  const result = await readCappedNoFollow(file, 1024);
  expectRaceRan(hook);
  expect(result).toEqual({ kind: "unavailable" });
});

it("refuses a file that grows past the cap after its size was checked, reading one byte over at most", async () => {
  const file = path.join(root, "leaf");
  await writeFile(file, "small");
  let bytesRead = 0;
  const hook = armRace("afterOpen", async (handle) => {
    const { stat, read } = handle;
    handle.stat = (async (options?: { bigint: boolean }) => {
      const seen = await stat.call(handle, options as never);
      if (!options) await appendFile(file, "x".repeat(100)); // the plain stat is the size check; bigint ones bind identity
      return seen;
    }) as typeof handle.stat;
    handle.read = (async (...args: Parameters<typeof read>) => {
      const result = await read.apply(handle, args);
      bytesRead += result.bytesRead;
      return result;
    }) as typeof handle.read;
  });
  const result = await readCappedNoFollow(file, 10);
  expectRaceRan(hook);
  expect(result).toEqual({ kind: "unavailable" });
  expect(bytesRead).toBe(11);
});

it("reads the whole file when the system returns it in small pieces", async () => {
  const file = path.join(root, "leaf");
  const text = "abcdefghij".repeat(5);
  await writeFile(file, text);
  const hook = armRace("afterOpen", async (handle) => {
    const { read } = handle;
    const readFew = (buffer: Buffer, offset: number, length: number, position: number | null): Promise<unknown> =>
      Reflect.apply(read, handle, [buffer, offset, Math.min(length, 7), position]);
    handle.read = readFew as typeof handle.read;
  });
  const result = await readCappedNoFollow(file, 1024);
  expectRaceRan(hook);
  expect(result).toEqual({ kind: "ok", body: text });
});

it("retries an exclusive-create collision with an ordinary file safely", async () => {
  const file = path.join(root, "new-store");
  const hook = armRace("beforeOpen", () => writeFile(file, "other writer\n"));
  await append(file);
  expectRaceRan(hook);
  expect(await readFile(file, "utf8")).toBe("other writer\nentry\n");
  expect(await readdir(root)).toEqual(["new-store"]); // the losing creation left no sibling behind
});
