/**
 * @file test/confined-delete-directory-sync.test.ts
 * @description How `fsyncConfinedDirectory` opens the directory it syncs when it is handed an exact identity.
 * POSIX keeps its read-only no-follow directory open. Windows must open the directory with write access, because
 * FlushFileBuffers requires a handle with GENERIC_WRITE (Microsoft Learn, FlushFileBuffers: "The file handle must
 * have the GENERIC_WRITE access right"), and an O_RDONLY open fails with EPERM at the sync; it therefore goes
 * through the same portable sync as every other Windows directory sync, which proves the pathname, the opened
 * handle and the pathname again all name the exact bigint identity and canonical directory. The Windows route is
 * taken on any host by simulating a runtime with no no-follow flags and platform `win32`; the opens are recorded
 * through a forwarding `node:fs/promises` mock, and nothing is weakened: a wrong identity or a redirected
 * directory is still refused.
 */
import * as nodeFsPromises from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { mkdtemp, rm, symlink, mkdir, lstat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { missingFlagsFs, setNoFollowFlagsMissing } from "./fixtures/missing-nofollow-flags.js";

const ACCESS_MODE_MASK = 3;
const opened: Array<{ target: string; flags: number }> = [];
const realFsPromises = { ...nodeFsPromises };
const HOST_IS_WINDOWS = process.platform === "win32";

vi.mock("node:fs", () => missingFlagsFs());
vi.mock("node:fs/promises", () => {
  const open = async (...args: unknown[]): Promise<unknown> => {
    const flags = Number(args[1] ?? 0);
    opened.push({ target: String(args[0]), flags });
    // A POSIX host refuses a read-write open of a directory (EISDIR) where Windows allows it, so the open that is
    // really performed there is read-only; the REQUESTED flags are what this test asserts.
    const performed = !HOST_IS_WINDOWS && (flags & ACCESS_MODE_MASK) === fsConstants.O_RDWR ? flags & ~ACCESS_MODE_MASK : flags;
    return (realFsPromises.open as (...rest: unknown[]) => Promise<unknown>)(args[0], performed, ...args.slice(2));
  };
  return { ...realFsPromises, open, default: { ...realFsPromises, open } };
});

import { fsyncConfinedDirectory } from "../src/utils/confined-delete.js";

let root = "";
let dir = "";

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "confined-sync-")));
  dir = path.join(root, "leaves");
  await mkdir(dir);
  opened.length = 0;
});
afterEach(async () => {
  setNoFollowFlagsMissing(false);
  await rm(root, { recursive: true, force: true });
});

async function identityOf(directory: string): Promise<{ dev: bigint; ino: bigint }> {
  const stat = await lstat(directory, { bigint: true });
  return { dev: stat.dev, ino: stat.ino };
}

/** The access mode (O_RDONLY 0, O_WRONLY 1, O_RDWR 2) of every open of `dir`. */
const accessModes = (): number[] => opened.filter((entry) => entry.target === dir).map((entry) => entry.flags & ACCESS_MODE_MASK);

describe("fsyncConfinedDirectory with an exact identity", () => {
  it("on the Windows route opens the directory read-write (write access), never read-only", async () => {
    setNoFollowFlagsMissing(true, "win32");
    await fsyncConfinedDirectory(root, dir, await identityOf(dir));
    expect(accessModes()).toEqual([fsConstants.O_RDWR]);
  });

  it("on the Windows route still refuses a different identity and a directory replaced by a link", async () => {
    setNoFollowFlagsMissing(true, "win32");
    const identity = await identityOf(dir);
    await expect(fsyncConfinedDirectory(root, dir, { dev: identity.dev, ino: identity.ino + 1n })).rejects.toThrow(/directory changed/);
    const real = path.join(root, "real");
    await mkdir(real);
    await rm(dir, { recursive: true });
    await symlink(real, dir, process.platform === "win32" ? "junction" : "dir");
    await expect(fsyncConfinedDirectory(root, dir, identity)).rejects.toThrow();
  });

  it("on the real runtime keeps its own route: POSIX stays read-only and no-follow, Windows is read-write", async () => {
    await fsyncConfinedDirectory(root, dir, await identityOf(dir));
    expect(accessModes()).toEqual([process.platform === "win32" ? fsConstants.O_RDWR : fsConstants.O_RDONLY]);
  });
});
