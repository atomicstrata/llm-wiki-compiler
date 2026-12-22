/**
 * @file test/bounded-wait-removal.test.ts
 * @description `removeDirectoryBounded` (test/fixtures/bounded-wait.ts), the cleanup the compiled fake-Codex launcher's
 * directory uses. Pinned with an injected remover, on any host: on Windows a removal refused with EBUSY or EPERM is
 * tried again a bounded number of times and then succeeds or throws the LAST error unchanged; every other code, and
 * every refusal on another platform, is thrown at once with no second attempt; it never swallows a failure. The real
 * removal of an existing directory is covered too. Pauses are shrunk to a millisecond so the case is deterministic.
 */
import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { removeDirectoryBounded } from "./fixtures/bounded-wait.js";

const refusal = (code: string): Error => Object.assign(new Error(`injected ${code}`), { code });
const ATTEMPTS_BOUND = 10;

/** A remover that rejects with `codes` in turn, then resolves; `calls` counts its invocations. */
function failing(codes: string[]): { remove: (directory: string) => Promise<void>; calls: () => number } {
  let calls = 0;
  return { calls: () => calls, remove: async () => { const code = codes[calls++]; if (code !== undefined) throw refusal(code); } };
}

describe("removeDirectoryBounded", () => {
  it("on Windows retries EBUSY and EPERM, then succeeds without throwing", async () => {
    const remover = failing(["EPERM", "EBUSY"]);
    await removeDirectoryBounded("x", { remove: remover.remove, platform: "win32", stepMs: 1 });
    expect(remover.calls()).toBe(3);
  });

  it("on Windows throws the last error after the bounded attempts and never loops forever", async () => {
    const remover = failing(Array(ATTEMPTS_BOUND + 5).fill("EPERM"));
    await expect(removeDirectoryBounded("x", { remove: remover.remove, platform: "win32", stepMs: 1 })).rejects.toMatchObject({ code: "EPERM" });
    expect(remover.calls()).toBe(ATTEMPTS_BOUND);
  });

  it("throws any other code at once on Windows, and any code at once on another platform", async () => {
    const other = failing(["EACCES"]);
    await expect(removeDirectoryBounded("x", { remove: other.remove, platform: "win32", stepMs: 1 })).rejects.toMatchObject({ code: "EACCES" });
    const posix = failing(["EPERM"]);
    await expect(removeDirectoryBounded("x", { remove: posix.remove, platform: "linux", stepMs: 1 })).rejects.toMatchObject({ code: "EPERM" });
    expect([other.calls(), posix.calls()]).toEqual([1, 1]);
  });

  it("really removes an existing directory tree, and an absent one is not an error", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "llmwiki-removal-"));
    await mkdir(path.join(dir, "inner"));
    await writeFile(path.join(dir, "inner", "file"), "x");
    await removeDirectoryBounded(dir);
    await expect(stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
    await removeDirectoryBounded(dir);
    await rm(dir, { recursive: true, force: true });
  });
});
