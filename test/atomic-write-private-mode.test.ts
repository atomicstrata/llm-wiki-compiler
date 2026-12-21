/**
 * @file test/atomic-write-private-mode.test.ts
 * @description The one private-mode judgment shared by the durable publication protocols
 * (`hasPrivateFileMode`) and what a publication group makes of it. POSIX is exact, special bits included: a
 * setuid, setgid or sticky bit, or any extra permission, is a mismatch. Windows reports 0666 for a writable file
 * and 0444 for a read-only one, so only read/write is judged there and no ACL or privacy is claimed. The group
 * witnesses plant real files and pin the platform only around the observation.
 */
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { hasPrivateFileMode } from "../src/utils/atomic-write-no-replace-durable.js";
import { observePublicationGroup } from "../src/utils/publication-group.js";

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
const roots: string[] = [];
afterEach(async () => {
  Object.defineProperty(process, "platform", realPlatform);
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("hasPrivateFileMode", () => {
  it("is exact on POSIX, including every special bit", () => {
    expect(hasPrivateFileMode(0o100600n, 0o600, "linux")).toBe(true);
    for (const wrong of [0o100666n, 0o100644n, 0o100640n, 0o104600n, 0o102600n, 0o101600n]) {
      expect(hasPrivateFileMode(wrong, 0o600, "darwin")).toBe(false);
    }
  });

  it("judges only read/write on Windows: 0666 and 0600 pass, a read-only 0444 does not", () => {
    expect(hasPrivateFileMode(0o100666n, 0o600, "win32")).toBe(true);
    expect(hasPrivateFileMode(0o100600n, 0o600, "win32")).toBe(true);
    expect(hasPrivateFileMode(0o100444n, 0o600, "win32")).toBe(false);
  });
});

/** A one-file publication group (the settled F leaf) whose file has `mode`, and what the observer says of it. */
async function observeSettled(mode: number, platform?: NodeJS.Platform): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "private-mode-"));
  roots.push(root);
  const file = path.join(root, "leaf.json");
  await writeFile(file, "{}\n");
  await chmod(file, mode);
  if (platform) Object.defineProperty(process, "platform", { value: platform, configurable: true });
  const observation = await observePublicationGroup(file, root, 1024);
  return observation.kind === "refused" ? observation.reason : observation.kind;
}

describe("a publication group's private-mode check on real files", () => {
  // Node on Windows can only manipulate the write permission (fs docs: "On Windows, only the write permission can be
  // manipulated"), so a real 0644 or setuid file cannot be made there: it reports 0666. The real-file wrong mode
  // there is a read-only file (0444); the synthetic exact-bit cases above and below cover the POSIX bits everywhere.
  it("accepts a private file and refuses this platform's genuinely wrong modes", async () => {
    expect(await observeSettled(0o600)).toBe("group");
    const wrong = process.platform === "win32" ? [0o444] : [0o644, 0o4600];
    for (const mode of wrong) expect(await observeSettled(mode)).toMatch(/private mode 0600/);
  });

  it("with the Windows platform pinned, accepts a writable 0666 file and refuses a read-only one (any host)", async () => {
    expect(await observeSettled(0o666, "win32")).toBe("group");
    expect(await observeSettled(0o444, "win32")).toMatch(/private mode 0600/);
  });

  it("with a POSIX platform pinned, refuses the extra bits a synthetic mode carries (any host)", () => {
    for (const wrong of [0o100666n, 0o104600n, 0o102600n, 0o101600n]) expect(hasPrivateFileMode(wrong, 0o600, "linux")).toBe(false);
  });
});
