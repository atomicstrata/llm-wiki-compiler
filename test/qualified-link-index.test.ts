/**
 * Qualified default-page identities are indexed only when the shared parser
 * accepts them, so lint, fix preview and answer citations agree on which
 * explicit targets are real. Listings are synthetic and in memory, so names that
 * some filesystems forbid (a colon, a backslash, a dot-only stem) are testable
 * on every platform. Bare-name indexing is unchanged and pinned alongside.
 */
import path from "node:path";
import { expect, it } from "bun:test";
import { classifyAnswerCitations } from "../src/citations/answer-report.js";
import { planLintFixesFrom } from "../src/linter/fix-plan.js";
import { retainedLinkTargets } from "../src/linter/link-targets.js";
import type { LintLinkSources } from "../src/linter/rules-shared.js";
import { checkBrokenWikilinksFrom } from "../src/linter/rules.js";
import { diskLocalRecordDirs } from "../src/storage/disk-local-record-dirs.js";
import { useTempRoot } from "./fixtures/temp-root.js";

const root = useTempRoot();
const VALID = ["concepts/alpha", "queries/alpha"];
const INVALID = ["concepts/foo:bar", "concepts/back\\slash", "concepts/..", "queries/foo:bar"];
const BODY = "A page body that is long enough to be a page on its own. ";
const FILES: Record<string, string> = {
  "wiki/concepts/alpha.md": BODY,
  "wiki/concepts/foo:bar.md": BODY,
  "wiki/concepts/back\\slash.md": BODY,
  "wiki/concepts/...md": BODY,
  "wiki/queries/alpha.md": BODY,
  "wiki/queries/foo:bar.md": BODY,
  "wiki/queries/answer.md": `${[...VALID, ...INVALID, "Alpha"].map((target) => `[[${target}]]`).join(" ")} ${BODY}`,
};

/** Page sources over the synthetic listing (a backslash name is only listed, never read back, on Windows); only the candidates touch the real temp root. */
function sources(): LintLinkSources {
  const directory = (relDir: string) => Object.keys(FILES).filter((file) => path.posix.dirname(file) === relDir.split(path.sep).join("/"));
  return {
    pages: {
      exists: async (relDir) => directory(relDir).length > 0,
      listNames: async (relDir) => directory(relDir).map((file) => path.posix.basename(file)),
      listEntries: async (relDir) => directory(relDir).map((file) => ({ name: path.posix.basename(file), kind: "file" as const })),
      readText: async (rel) => FILES[rel.split(path.sep).join("/")] ?? "",
      locate: (rel) => path.join("/project", rel),
    },
    candidates: diskLocalRecordDirs(root.dir),
  };
}

const retained = Object.keys(FILES).filter((file) => !file.endsWith("answer.md")).map((file) => {
  const pageDirectory = path.posix.basename(path.posix.dirname(file)) as "concepts" | "queries";
  const slug = path.posix.basename(file, ".md");
  return { id: `${pageDirectory}/${slug}` as const, pageDirectory, slug, aliases: [] };
});

it("indexes valid qualified identities and every bare stem, and no invalid qualified identity", () => {
  const pages = Object.keys(FILES).map((file) => ({ filePath: path.join("/project", file) }));
  const targets = retainedLinkTargets(pages, sources().pages);
  for (const valid of VALID) expect(targets.has(valid)).toBe(true);
  for (const invalid of INVALID) expect(targets.has(invalid)).toBe(false);
  for (const bare of ["alpha", "foo:bar", "..", "answer"]) expect(targets.has(bare)).toBe(true);
  // The bare stem is whatever this platform's basename makes of every listed path: a
  // backslash separates segments on Windows, so the same name has a different stem there.
  for (const { filePath } of pages) expect(targets.has(path.basename(filePath, ".md").toLowerCase())).toBe(true);
});

it("lint reports exactly the invalid qualified targets as broken", async () => {
  const broken = (await checkBrokenWikilinksFrom(sources(), "generic")).filter((result) => result.rule === "broken-wikilink");
  expect(INVALID.every((target) => broken.some((result) => result.message.includes(`[[${target}]]`)))).toBe(true);
  expect(broken).toHaveLength(INVALID.length);
});

it("fix preview plans exactly the invalid qualified targets and no valid one", async () => {
  const plans = await planLintFixesFrom(sources(), "generic");
  expect(plans).toHaveLength(INVALID.length);
});

it("answer citations agree with lint: valid resolve, invalid stay broken", () => {
  const answer = [...VALID, ...INVALID].map((target) => `[[${target}]]`).join(" ");
  const report = classifyAnswerCitations(answer, { retained, pending: [] });
  const status = Object.fromEntries(report.citations.map((citation) => [citation.target, citation.status]));
  for (const valid of VALID) expect(status[valid]).toBe("resolved");
  for (const invalid of INVALID) expect(status[invalid]).toBe("broken");
});
