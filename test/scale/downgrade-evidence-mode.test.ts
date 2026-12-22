/**
 * @file test/scale/downgrade-evidence-mode.test.ts
 * @description The evidence-mode check of the scale-down publication protocol. POSIX keeps comparing every
 * permission, setuid and sticky bit against 0600. Windows reports one fixed read-write mode (0666, or 0444 when
 * read-only) for any file, so only read/write is validated there; no ACL is inspected and no privacy is implied.
 * Pinned by platform, so both policies run on every host.
 */
import { describe, expect, it } from "bun:test";
import { hasEvidenceMode } from "../../src/scale/downgrade-evidence-write.js";

describe("evidence mode on POSIX", () => {
  it("accepts exactly 0600, including no special bits", () => {
    expect(hasEvidenceMode(0o100600n, "linux")).toBe(true);
    for (const wrong of [0o100666n, 0o100644n, 0o104600n, 0o102600n, 0o101600n]) expect(hasEvidenceMode(wrong, "darwin")).toBe(false);
  });
});

describe("evidence mode on Windows", () => {
  it("accepts the reported read-write mode and refuses a read-only or unreadable file", () => {
    expect(hasEvidenceMode(0o100666n, "win32")).toBe(true);
    expect(hasEvidenceMode(0o100600n, "win32")).toBe(true);
    expect(hasEvidenceMode(0o100444n, "win32")).toBe(false);
    expect(hasEvidenceMode(0o100000n, "win32")).toBe(false);
  });
});
