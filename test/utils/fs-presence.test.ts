/**
 * @file test/utils/fs-presence.test.ts
 * @description The shared presence primitive keeps "not there" distinct from "could
 * not tell". Collapsing the two is the shape behind a whole defect class: callers that
 * treat absence as permissive would silently relax a safety state on a permission flip
 * or I/O fault. Absence must be PROVED (ENOENT); every other fault is `unavailable`.
 */

import { lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { allowListing, denyDirectoryAccess } from "../fixtures/platform-file-errors.js";
import { useTempRoot } from "../fixtures/temp-root.js";
import { lstatLeaf, readDirectoryNames } from "../../src/utils/fs-presence.js";

/** A single name past the 32767-character extended path limit; 300 characters is only a missing file there (ENOENT). */
const WINDOWS_NAME_BEYOND_EXTENDED_LIMIT = 33_000;

describe("filesystem presence classification", () => {
  const root = useTempRoot();

  it("proves absence only on ENOENT and reports every other fault as unavailable", async () => {
    const blocked = path.join(root.dir, "blocked");
    await mkdir(blocked, { recursive: true });
    const leaf = path.join(blocked, "leaf.json");
    await writeFile(leaf, "{}");
    expect((await lstatLeaf(leaf)).kind).toBe("present");
    expect((await lstatLeaf(path.join(blocked, "missing.json"))).kind).toBe("absent");
    // POSIX: one `chmod 000` on the directory makes both the leaf's lstat and the listing fail. Windows has no such
    // parent control (a directory's ACL does not govern its children, and traversal is not enforced), so there the
    // listing is denied by a proven ACL on the directory, and the lstat fault is an independent real non-ENOENT error:
    // a path longer than the 32767-character extended limit (Microsoft, Maximum Path Length Limitation), which the
    // OS answers ENAMETOOLONG. The precondition is asserted, so a platform that answers ENOENT fails loudly.
    try {
      await denyDirectoryAccess(blocked);
      expect((await readDirectoryNames(blocked)).kind).toBe("unavailable");
      if (process.platform === "win32") {
        const tooLong = "x".repeat(WINDOWS_NAME_BEYOND_EXTENDED_LIMIT);
        await expect(lstat(tooLong)).rejects.toMatchObject({ code: "ENAMETOOLONG" });
        expect((await lstatLeaf(tooLong)).kind).toBe("unavailable");
      } else {
        expect((await lstatLeaf(leaf)).kind).toBe("unavailable");
      }
    } finally {
      await allowListing(blocked);
    }
  });

  it("distinguishes an absent directory from an unreadable one", async () => {
    expect((await readDirectoryNames(path.join(root.dir, "nope"))).kind).toBe("absent");
    const present = await readDirectoryNames(root.dir);
    expect(present.kind).toBe("entries");
  });
});
