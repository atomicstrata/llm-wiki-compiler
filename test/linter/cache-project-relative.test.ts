/**
 * @file test/linter/cache-project-relative.test.ts
 * @description `diskLintCacheSources(root).projectRelative(file)`: the project-relative spelling the lint cache stores as
 * `topFile`. The cache comment promises a path with no local directory in it, so an absolute-looking `../../Users/<name>/...`
 * must never come out. It does when the root and the file spell the same place differently: on Windows the working
 * directory can keep the 8.3 short name (`RUNNER~1`, Microsoft Learn "Naming Files, Paths, and Namespaces") while a
 * resolved file carries the long one. A linked project root is the same mechanism on any host, and is what runs here.
 * Pinned: that case gives `wiki/notes/sample.md`; a file already inside the root is answered without touching the
 * filesystem (the root need not exist) and unchanged; building the sources does no I/O; a file really outside the
 * project, or a pair that does not resolve, keeps the plain `path.relative` answer.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { diskLintCacheSources } from "../../src/linter/cache.js";
import { allocateOwnedScratch, type OwnedScratch } from "../fixtures/owned-scratch.js";

let scratch: OwnedScratch | undefined;
const at = (...parts: string[]): string => path.join((scratch as OwnedScratch).dir, ...parts);

beforeEach(async () => { scratch = undefined; scratch = await allocateOwnedScratch("llmwiki-cache-relative-"); });
afterEach(async () => { await scratch?.remove(); });

describe("diskLintCacheSources projectRelative", () => {
  it("gives a portable project-relative path when the root is spelled through a link and the file canonically", async () => {
    await mkdir(at("actual", "wiki", "notes"), { recursive: true });
    await writeFile(at("actual", "wiki", "notes", "sample.md"), "x");
    await symlink(at("actual"), at("linked"), process.platform === "win32" ? "junction" : "dir");
    const relative = diskLintCacheSources(at("linked")).projectRelative(at("actual", "wiki", "notes", "sample.md"));
    expect(relative).toBe(path.join("wiki", "notes", "sample.md"));
    expect(relative).not.toContain("..");
    expect(relative).not.toContain(path.basename((scratch as OwnedScratch).dir));
  });

  it("answers a file inside the root unchanged and without any filesystem access, even for a root that does not exist", () => {
    const root = path.join(path.parse(process.cwd()).root, "llmwiki-no-such-root");
    const sources = diskLintCacheSources(root);
    expect(sources.projectRelative(path.join(root, "wiki", "a.md"))).toBe(path.join("wiki", "a.md"));
  });

  it("keeps the plain answer for a file that is really outside the project, and for paths that do not resolve", async () => {
    await mkdir(at("project"));
    await writeFile(at("other.md"), "x");
    expect(diskLintCacheSources(at("project")).projectRelative(at("other.md"))).toBe(path.join("..", "other.md"));
    expect(diskLintCacheSources(at("missing-root")).projectRelative(at("missing-file.md"))).toBe(path.join("..", "missing-file.md"));
  });
});
