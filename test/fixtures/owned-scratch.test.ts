/**
 * @file test/fixtures/owned-scratch.test.ts
 * @description Cleanup removes only the directory its own allocation returned: a failed allocation yields no handle,
 * an allocator answering a foreign location is refused, and a sibling directory that merely shares the temporary
 * directory and the prefix is never touched. Every remover is a recording spy, so nothing here can delete anything
 * except the one real directory the last test allocates and removes through the production path.
 */
import { describe, expect, it, vi } from "bun:test";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { allocateOwnedScratch } from "./owned-scratch.js";

const spyRemover = () => vi.fn(async () => {});

describe("owned scratch", () => {
  it("yields no handle when allocation fails, so there is nothing to remove", async () => {
    const allocate = vi.fn(async () => { throw new Error("no temporary location"); });
    await expect(allocateOwnedScratch("llmwiki-owned-", allocate)).rejects.toThrow("no temporary location");
  });

  it("allocates under os.tmpdir() with the given prefix, never a hard-coded /tmp", async () => {
    const allocate = vi.fn(async (prefixPath: string) => `${prefixPath}abc123`);
    const scratch = await allocateOwnedScratch("llmwiki-owned-", allocate);
    expect(allocate).toHaveBeenCalledWith(path.join(tmpdir(), "llmwiki-owned-"));
    expect(path.dirname(scratch.dir)).toBe(tmpdir());
  });

  it.each([
    ["an empty answer", ""],
    ["a relative path", "relative/scratch"],
    ["the filesystem root", path.parse(tmpdir()).root],
    ["the home directory", homedir()],
    ["the temporary directory itself", tmpdir()],
    ["a sibling outside the temporary directory", path.join(path.dirname(tmpdir()), "llmwiki-owned-elsewhere")],
  ])("refuses an allocator that answers %s", async (_label, answer) => {
    await expect(allocateOwnedScratch("llmwiki-owned-", async () => answer)).rejects.toThrow("did not return a directory below");
  });

  it("removes exactly its own allocated path and never an unrelated directory under the same temporary directory", async () => {
    const own = path.join(tmpdir(), "llmwiki-owned-OWN111");
    const unrelated = path.join(tmpdir(), "llmwiki-owned-OTHER2");
    const scratch = await allocateOwnedScratch("llmwiki-owned-", async () => own);
    const remover = spyRemover();
    await scratch.remove(remover);
    expect(remover).toHaveBeenCalledTimes(1);
    expect(remover).toHaveBeenCalledWith(own, { recursive: true, force: true });
    expect(remover).not.toHaveBeenCalledWith(unrelated, expect.anything());
  });

  it("removes at most once", async () => {
    const scratch = await allocateOwnedScratch("llmwiki-owned-", async (prefixPath) => `${prefixPath}once01`);
    const remover = spyRemover();
    await scratch.remove(remover);
    await scratch.remove(remover);
    expect(remover).toHaveBeenCalledTimes(1);
  });

  it("allocates and removes a real directory through the production path", async () => {
    const scratch = await allocateOwnedScratch("llmwiki-owned-");
    expect(existsSync(scratch.dir)).toBe(true);
    await scratch.remove();
    expect(existsSync(scratch.dir)).toBe(false);
  });
});
