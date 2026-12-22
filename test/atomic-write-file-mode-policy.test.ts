/**
 * @file test/atomic-write-file-mode-policy.test.ts
 * @description The private-leaf mode check. POSIX compares permission bits exactly. Windows reports 0666 for a
 * writable file and 0444 for a read-only one regardless of the requested mode, so only read/write is validated
 * there (never ACL privacy). Both policies are pinned by platform so they run on any host.
 */
import { describe, expect, it } from "bun:test";
import { fileModeMatches } from "../src/utils/atomic-write-no-replace-durable.js";

describe("private leaf mode on POSIX", () => {
  it("requires exactly the requested permission bits", () => {
    expect(fileModeMatches(0o100600n, 0o600, "linux")).toBe(true);
    expect(fileModeMatches(0o100666n, 0o600, "linux")).toBe(false);
    expect(fileModeMatches(0o100644n, 0o600, "darwin")).toBe(false);
  });
});

describe("private leaf mode on Windows", () => {
  it("accepts the reported read-write mode for a writable request, as the key-leaf policy does", () => {
    expect(fileModeMatches(0o100666n, 0o600, "win32")).toBe(true);
  });

  it("refuses a read-only file where a writable one was requested, and the reverse", () => {
    expect(fileModeMatches(0o100444n, 0o600, "win32")).toBe(false);
    expect(fileModeMatches(0o100666n, 0o400, "win32")).toBe(false);
    expect(fileModeMatches(0o100444n, 0o400, "win32")).toBe(true);
  });

  it("refuses an unreadable report", () => {
    expect(fileModeMatches(0o100000n, 0o600, "win32")).toBe(false);
    expect(fileModeMatches(0o100200n, 0o600, "win32")).toBe(false);
  });
});
