/**
 * @file test/storage/bundle-tree-accessible-windows.test.ts
 * @description `locationAccessible` where `access` only reports that the link ENTRY exists (Windows): a dangling link
 * must still reject, because the helper follows the target with `stat` there. The Windows `access` answer is
 * simulated by a mocked `access` that always resolves, with the platform reported as `win32`; off Windows the helper
 * keeps using `access`, which this file also pins with the platform reported as `linux` (a mocked `access` that
 * rejects must be what a non-Windows caller sees), so the file means the same on every host. The simulation proves the choice of call, not NTFS behaviour.
 */
import { afterEach, describe, expect, it, vi } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const realFsPromises = { ...(await import("node:fs/promises")) };
const accessAnswer = { rejectWith: null as Error | null };
vi.mock("node:fs/promises", () => ({
  ...realFsPromises,
  access: (() => (accessAnswer.rejectWith === null ? Promise.resolve() : Promise.reject(accessAnswer.rejectWith))) as typeof realFsPromises.access,
}));

import { locationAccessible } from "../../src/storage/disk-bundle-tree.js";

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
const roots: string[] = [];
afterEach(() => {
  Object.defineProperty(process, "platform", realPlatform);
  accessAnswer.rejectWith = null;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const scratch = (): string => { const dir = mkdtempSync(path.join(tmpdir(), "llmwiki-accessible-")); roots.push(dir); return dir; };
const codeOf = (work: Promise<unknown>): Promise<string> => work.then(() => "resolved", (error: NodeJS.ErrnoException) => error.code ?? "error");

describe("locationAccessible when access accepts a link entry", () => {
  it("on win32 rejects a dangling link and absent name, and resolves for a file and a link to it", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    const dir = scratch();
    writeFileSync(path.join(dir, "a.md"), "x");
    symlinkSync("a.md", path.join(dir, "to-file"));
    symlinkSync("no-such-target.md", path.join(dir, "dangling.md"));
    expect(await codeOf(locationAccessible(path.join(dir, "dangling.md")))).toBe("ENOENT");
    expect(await codeOf(locationAccessible(path.join(dir, "absent.md")))).toBe("ENOENT");
    expect([await codeOf(locationAccessible(path.join(dir, "a.md"))), await codeOf(locationAccessible(path.join(dir, "to-file")))]).toEqual(["resolved", "resolved"]);
  });

  it("elsewhere still asks access itself, with its own error", async () => {
    // Reported explicitly: on a native Windows run the real platform is win32, and this arm is the non-Windows one.
    Object.defineProperty(process, "platform", { value: "linux" });
    accessAnswer.rejectWith = Object.assign(new Error("EACCES: injected"), { code: "EACCES" });
    expect(await codeOf(locationAccessible(path.join(scratch(), "x")))).toBe("EACCES");
  });
});
