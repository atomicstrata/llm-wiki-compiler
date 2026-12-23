/**
 * Mixed-version lock records preserve public timestamp comparison and strict
 * runtime epoch identity. No legacy reader must interpret an epoch as ps text.
 *
 * Two contracts, chosen by the platform the code runs on. POSIX: the owner record carries the ambient `ps` text AND an
 * epoch identity, and a live holder is classified `live`. Windows has no `ps` and no comparable start identity (the
 * reader never invokes `ps` there, so none is recorded or compared): the record is the pid alone, a live holder is
 * `unobservable-unrecorded` (or `unobservable-unreadable` when a record names an identity that cannot be checked), and
 * NONE of those is ever stale; only a dead pid is. The Windows contract also runs on any other host, through a fresh
 * module instance with the platform pinned to win32, so it is exercised (and can go red) off Windows too.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as realOwners from "../src/utils/lock-owner.js";
import { psLstart } from "./fixtures/ps-lstart.js";

type Owners = typeof realOwners;

/** A pid no process can have (above every platform's pid limit): signal 0 answers ESRCH. */
const DEAD_PID = 999999;
const ALIEN_START = "Thu Jan 01 00:00:00 1970";
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

/** Exact ambient rendering compared by baseline public lock readers (POSIX only: Windows never renders one). */
const legacyStart = (): Promise<string> => psLstart(process.pid);

/** Register the public-format cases for `owners`, each asserting the contract of the platform it runs under. */
function publicFormatCases(owners: Owners): void {
  const { classifyOwnerLiveness, isLockRecordStale, parseOwner, readProcessStartTime, serializeOwner } = owners;
  const windows = (): boolean => process.platform === "win32";

  it("writes the old reader field plus a preferred epoch for new readers, or only the pid on Windows", async () => {
    const text = serializeOwner(process.pid);
    const wire = JSON.parse(text);
    const owner = parseOwner(text)!;
    if (windows()) {
      // No identity of either kind is recorded or readable, and a live holder is neither claimed live nor reclaimable.
      expect(Object.keys(wire)).toEqual(["pid"]);
      expect(readProcessStartTime(process.pid)).toBeNull();
      expect(classifyOwnerLiveness(owner)).toBe("unobservable-unrecorded");
      expect(isLockRecordStale(owner)).toBe(false);
      return;
    }
    expect(wire.startTime).toBe(await legacyStart());
    expect(wire.identity).toBe(readProcessStartTime(process.pid));
    expect(owner.startTime).toBe(wire.identity);
    expect(classifyOwnerLiveness(owner)).toBe("live");
    expect(isLockRecordStale(owner)).toBe(false);
  });

  it("retains baseline reclamation for timestamp-only legacy records, and never reclaims a live holder it cannot compare on Windows", async () => {
    const reused = { pid: process.pid, startTime: ALIEN_START };
    if (windows()) {
      // No ambient rendering exists to compare, so neither a matching nor an alien timestamp can prove reuse.
      expect([isLockRecordStale(reused), isLockRecordStale({ pid: process.pid, startTime: "Mon Dec 21 10:00:00 2026" })]).toEqual([false, false]);
      expect(classifyOwnerLiveness(reused)).toBe("unobservable-unreadable");
      return;
    }
    expect(isLockRecordStale({ pid: process.pid, startTime: await legacyStart() })).toBe(false);
    expect(isLockRecordStale(reused)).toBe(true);
    // New lease consumers must not accidentally acquire the legacy comparison.
    expect(classifyOwnerLiveness(reused)).toBe("unobservable-unrecognised");
  });

  it("prefers the epoch over stale legacy text and still detects epoch mismatch, which Windows cannot compare", () => {
    const owner = (identity: string) => parseOwner(JSON.stringify({
      pid: process.pid, startTime: "old ambient text", identity,
    }))!;
    if (windows()) {
      for (const identity of ["unix:1", "unix:99999999999", "future:identity"]) expect(isLockRecordStale(owner(identity))).toBe(false);
      expect(classifyOwnerLiveness(owner("unix:1"))).toBe("unobservable-unreadable");
      return;
    }
    expect(isLockRecordStale(owner(readProcessStartTime(process.pid)!))).toBe(false);
    expect(isLockRecordStale(owner("unix:1"))).toBe(true);
    expect(isLockRecordStale(owner("future:identity"))).toBe(false);
  });

  it("reads retained internal epoch-in-startTime records without changing lease format", () => {
    if (windows()) {
      const record = parseOwner(JSON.stringify({ pid: process.pid, startTime: "unix:12345" }))!;
      expect(classifyOwnerLiveness(record)).toBe("unobservable-unreadable");
      expect(isLockRecordStale(record)).toBe(false);
      return;
    }
    const owner = parseOwner(JSON.stringify({ pid: process.pid, startTime: readProcessStartTime(process.pid) }))!;
    expect(classifyOwnerLiveness(owner)).toBe("live");
    expect(isLockRecordStale(owner)).toBe(false);
  });

  it("still reclaims a dead holder on every platform: a pid that no longer exists needs no identity", () => {
    expect(isLockRecordStale({ pid: DEAD_PID })).toBe(true);
    expect(isLockRecordStale({ pid: DEAD_PID, startTime: ALIEN_START })).toBe(true);
    expect(classifyOwnerLiveness({ pid: DEAD_PID })).toBe("stale");
  });
}

describe("public lock record format", () => publicFormatCases(realOwners));

// The Windows contract on any other host: a fresh module instance (empty identity caches) with the platform pinned.
if (process.platform !== "win32") {
  const FRESH_INSTANCE = "win32-parity";
  const windowsOwners = await import(`../src/utils/lock-owner.js?${FRESH_INSTANCE}=1`) as Owners;
  describe("public lock record format on a simulated Windows platform", () => {
    beforeEach(() => { Object.defineProperty(process, "platform", { value: "win32" }); });
    afterEach(() => { Object.defineProperty(process, "platform", realPlatform); });
    publicFormatCases(windowsOwners);
  });
}
