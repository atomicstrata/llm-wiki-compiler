/**
 * @file test/lock-owner-win32.test.ts
 * @description Windows lock identity. A POSIX-layer `ps` on `PATH` numbers processes in its own pid namespace, so
 * on win32 it must NEVER be consulted for a start identity: no identity is recorded or compared, liveness stays
 * PID-only and conservative, and a live holder is not reclaimed. The platform is simulated here (and is the real
 * one on native Windows) with a misleading, plausible `ps` standing behind `execFileSync` that records any call.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { acquireLock, releaseLock } from "../src/utils/lock.js";
import { LLMWIKI_DIR } from "../src/utils/constants.js";
import { cleanupRootWithOutside, makeRootWithOutside } from "./trust/fixture.js";
import { plantLockLeaf, startIdleChild } from "./fixtures/idle-child.js";

// Snapshot the real module before vi.mock replaces it; the decoy answers only for `ps`.
const realChildProcess = { ...(await import("node:child_process")) };
const decoy = { psCalls: [] as string[][] };
const MISLEADING_LSTART = "Thu Jan  1 00:00:00 1970\n";
vi.mock("node:child_process", () => ({
  ...realChildProcess,
  execFileSync: ((file: string, args: string[], ...rest: unknown[]) => {
    if (file !== "ps") return (realChildProcess.execFileSync as (...all: unknown[]) => unknown)(file, args, ...rest);
    decoy.psCalls.push(args);
    return Buffer.from(MISLEADING_LSTART);
  }) as typeof realChildProcess.execFileSync,
}));

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
// A fresh module instance (empty identity caches); the query is computed so the specifier is not resolved statically.
const FRESH_INSTANCE = "win32";
const owners = await import(`../src/utils/lock-owner.js?${FRESH_INSTANCE}=1`) as typeof import("../src/utils/lock-owner.js");
const LOCK_REL = `${LLMWIKI_DIR}/lock`;
const DEAD_PID = 999999;

let child: ChildProcess;
let root = "";
let outsideDir = "";
beforeAll(async () => { child = await startIdleChild(); });
afterAll(() => { child.kill("SIGKILL"); });
beforeEach(async () => {
  Object.defineProperty(process, "platform", { value: "win32" });
  decoy.psCalls.length = 0;
  ({ root, outsideDir } = await makeRootWithOutside("lock-owner-win32-"));
});
afterEach(async () => {
  Object.defineProperty(process, "platform", realPlatform);
  await cleanupRootWithOutside({ root, outsideDir });
});

const plant = (content: string): Promise<void> => plantLockLeaf(root, content);

describe("lock owner identity on win32", () => {
  it("never consults ps for an identity, canonical or legacy, and records PID only", () => {
    const livePid = child.pid!;
    expect(owners.readProcessStartTime(livePid)).toBeNull();
    for (const pid of [livePid, process.pid]) {
      const record = JSON.parse(owners.serializeOwner(pid)) as Record<string, unknown>;
      expect(Object.keys(record)).toEqual(["pid"]);
    }
    expect(decoy.psCalls).toEqual([]);
  });

  it("does not reclaim a live holder whose recorded identity it cannot check", async () => {
    const livePid = child.pid!;
    expect(owners.classifyOwnerLiveness({ pid: livePid, startTime: "unix:1" })).toBe("unobservable-unreadable");
    expect(owners.isOwnerStale({ pid: livePid, startTime: "unix:1" })).toBe(false);
    expect(owners.isLockRecordStale({ pid: livePid, startTime: "Thu Jan  1 00:00:00 1970" })).toBe(false);
    for (const record of [{ pid: livePid, startTime: "unix:1" }, { pid: livePid, startTime: "Thu Jan  1 00:00:00 1970" }, { pid: livePid }]) {
      await plant(JSON.stringify(record));
      expect(await acquireLock(root)).toBe(false);
      expect(JSON.parse(await readFile(path.join(root, LOCK_REL), "utf-8"))).toEqual(record);
    }
    expect(decoy.psCalls).toEqual([]);
  });

  it("still reclaims a dead holder, which needs no identity", async () => {
    expect(owners.isOwnerStale({ pid: DEAD_PID })).toBe(true);
    await plant(JSON.stringify({ pid: DEAD_PID, startTime: "unix:1" }));
    expect(await acquireLock(root)).toBe(true);
    await releaseLock(root);
    expect(decoy.psCalls).toEqual([]);
  });
});
