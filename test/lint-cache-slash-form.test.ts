/**
 * @file test/lint-cache-slash-form.test.ts
 * @description Regression for the lint cache's persisted `topFile` spelling. The viewer's Lint panel routes a
 * row to its page only when `topFile` matches `wiki/<dir>/<slug>.md` with forward slashes, but the writer asks
 * the project for `path.relative(root, file)`, which answers with backslashes on Windows. The cache must
 * therefore persist slash form, for absolutised and already-relative files alike.
 *
 * Two witnesses. (1) `toSlashForm` is run with the Windows separator over real `path.win32` joins and
 * relatives, so Windows spelling is exercised on any host, and a POSIX name holding a literal backslash is
 * shown unchanged. (2) The real writer and reader run over a real temp project with natively joined
 * files, and the viewer panel is rendered from what the reader returned: its FIX cell must link the page.
 */
import { mkdtemp, rm } from "fs/promises";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readLintCache, toSlashForm, writeLintCache } from "../src/linter/cache.js";
import { conceptPage, pagesEnvelope, renderHealthRoute, type Payload } from "./fixtures/viewer-health-fixture.js";

const WINDOWS_ROOT = "C:\\Users\\dev\\project";
let tmpDir = "";
beforeEach(async () => { tmpDir = await mkdtemp(path.join(os.tmpdir(), "lint-cache-slash-")); });
afterEach(async () => { await rm(tmpDir, { recursive: true, force: true }); });

/** The panel's first FIX cell for a cache entry, rendered by the real viewer script. */
async function fixLinkFor(entry: unknown): Promise<string | null> {
  const pages = pagesEnvelope([conceptPage("alpha")]);
  const main = await renderHealthRoute({ concepts: 1, queries: 0, sourceFiles: 1, sources: 1, lint: entry as Payload }, pages);
  return main.querySelector(".lint-row:not(.is-head) a.lint-fix")?.getAttribute("href") ?? null;
}

describe("toSlashForm over Windows path spellings", () => {
  it("turns what path.win32 joins and relatives answer into the viewer's slash form", () => {
    const absolute = path.win32.join(WINDOWS_ROOT, "wiki", "concepts", "alpha.md");
    const relative = path.win32.relative(WINDOWS_ROOT, absolute);
    expect(relative).toBe("wiki\\concepts\\alpha.md");
    expect(toSlashForm(relative, path.win32.sep)).toBe("wiki/concepts/alpha.md");
    expect(toSlashForm(path.win32.join("wiki", "queries", "q.md"), path.win32.sep)).toBe("wiki/queries/q.md");
  });

  it("leaves a POSIX name that contains a literal backslash exactly as it is", () => {
    expect(toSlashForm("wiki/concepts/odd\\name.md", "/")).toBe("wiki/concepts/odd\\name.md");
  });
});

describe("the writer persists slash form through the real aggregation", () => {
  it("uses the platform separator for both an absolutised and an already-relative file", async () => {
    const nativeRelative = path.join("wiki", "concepts", "alpha.md");
    await writeLintCache(tmpDir, { errors: 2, warnings: 0, info: 0, results: [
      { rule: "broken-wikilink", severity: "error", file: path.join(tmpDir, nativeRelative), message: "" },
      { rule: "orphaned-page", severity: "error", file: nativeRelative, message: "" },
    ] });
    const entry = await readLintCache(tmpDir);
    expect(entry?.rules?.map((rule) => rule.topFile)).toEqual(["wiki/concepts/alpha.md", "wiki/concepts/alpha.md"]);
  });

  it("hands the viewer a topFile its page-link pattern routes to the page", async () => {
    await writeLintCache(tmpDir, { errors: 1, warnings: 0, info: 0, results: [
      { rule: "broken-wikilink", severity: "error", file: path.join(tmpDir, "wiki", "concepts", "alpha.md"), message: "" },
    ] });
    expect(await fixLinkFor(await readLintCache(tmpDir))).toBe("#/concepts/alpha");
  });
});
