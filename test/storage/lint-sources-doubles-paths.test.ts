/**
 * @file test/storage/lint-sources-doubles-paths.test.ts
 * @description The in-memory lint sources answer for the paths production really passes them: native relative
 * paths built with `path.join` (backslashes on Windows) against a copy keyed by slash. A cited source the copy
 * holds must be found through `path.join("sources", file)`, so the broken-citation walker reports nothing for
 * it and does report a genuinely missing one; logs are slash-form on every host.
 */
import { describe, expect, it } from "bun:test";
import path from "node:path";
import { checkBrokenCitationsFrom } from "../../src/linter/rules-citations.js";
import { SOURCES_DIR } from "../../src/utils/constants.js";
import { lintSourcesOver, NO_ENTITIES, type CopiedLintProject } from "./lint-sources-doubles.js";

const project = {
  dir: "/project",
  copy: {
    files: new Map([[`${SOURCES_DIR}/held.md`, "one\ntwo\n"], ["wiki/concepts/alpha.md", "# Alpha\n\nClaim ^[held.md] and claim ^[missing.md].\n"]]),
    listings: new Map([["wiki/concepts", [{ name: "alpha.md", kind: "file" as const }]], [SOURCES_DIR, [{ name: "held.md", kind: "file" as const }]]]),
  },
  onDisk: { real: "/project" },
} as unknown as CopiedLintProject;

describe("the copied lint sources take native relative paths", () => {
  it("find a held cited source and a held page through path.join, and answer not-held for the rest", async () => {
    const log: string[] = [];
    const sources = lintSourcesOver(project, log, NO_ENTITIES);
    expect(await sources.cited.exists(path.join(SOURCES_DIR, "held.md"))).toBe(true);
    expect(await sources.cited.exists(path.join(SOURCES_DIR, "missing.md"))).toBe(false);
    expect(await sources.pages.exists(path.join("wiki", "concepts"))).toBe(true);
    expect(await sources.pages.readText(path.join("wiki", "concepts", "alpha.md"))).toContain("# Alpha");
    expect(log).toEqual([`cited ${SOURCES_DIR}/held.md`, `cited ${SOURCES_DIR}/missing.md`, "page wiki/concepts/alpha.md"]);
  });

  it("let the real broken-citation walker report only the missing source", async () => {
    const sources = lintSourcesOver(project, [], NO_ENTITIES);
    const found = await checkBrokenCitationsFrom({ pages: sources.pages, cited: sources.cited });
    expect(found.map((one) => [one.rule, one.message])).toEqual([["broken-citation", "Broken citation ^[missing.md] — source file not found"]]);
  });
});
