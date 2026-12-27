/**
 * @file test/fixtures/empty-extraction-project.ts
 * @description Shared fixture for the incumbent-compile empty-extraction
 * tests: a one-source compile project plus a deterministic provider double
 * (no network). Extraction answers with the concepts a source names on its
 * `Concepts:` line; `!empty` answers an explicit, schema-valid empty list (a
 * completed extraction) and each `FAILURES` marker answers a genuine failure
 * (refusal text, malformed JSON, a list filtered to empty). Page generation
 * records every prompt so a test can tell a clean rebuild (no "Existing page
 * to update") from an update that reuses the old page. The ownership
 * assertions shared by the clean-rebuild and live-completion cases live here
 * too, so every case checks the same final ownership the same way, as does the
 * plain-skips-but-forced-runs check of the explicit rebuild cases.
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "bun:test";
import { compileAndReport } from "../../src/compiler/index.js";
import { parseFrontmatter } from "../../src/utils/markdown.js";
import type { WikiState } from "../../src/utils/types.js";
import { useCompileProject, type CompileProjectCtx } from "./compile-project.js";
import { AnthropicProvider } from "../../src/providers/anthropic.js";
import { installProviderDouble, mocked } from "./provider-double.js";

/** Genuine failure answers a model or provider can return; none is an explicit empty result. */
export const FAILURES: Record<string, string> = {
  "!refuse": "I can't help with extracting concepts from this document.",
  "!malformed": "{\"concepts\": [",
  "!filtered": JSON.stringify({ concepts: [{ concept: 7, summary: "bad", is_new: true }] }),
};

/** The marker a page prompt carries only when it updates the old page rather than rebuilding cleanly. */
export const EXISTING_PAGE_MARKER = "Existing page to update";

/** The answer for an extraction prompt: the source's `Concepts:` line, `!empty`, or a failure marker. */
function answer(system: string): string {
  const line = /^Concepts: (.*)$/m.exec(system.split("--- SOURCE DOCUMENT ---").pop() ?? "")?.[1] ?? "";
  if (line === "!empty") return JSON.stringify({ concepts: [] });
  if (line in FAILURES) return FAILURES[line]!;
  return JSON.stringify({ concepts: line.split(",").map((name) => ({ concept: name.trim(), summary: `${name.trim()} summary.`, is_new: true })) });
}

/** The prompts each model phase received. */
export interface ProviderCalls { extractions: string[]; pages: string[] }

/** Stub both model phases and embeddings (streams stay unmocked); returns the prompts each phase received. */
export function stubProvider(): ProviderCalls {
  const calls: ProviderCalls = { extractions: [], pages: [] };
  installProviderDouble({
    extract: (system) => { calls.extractions.push(system); return answer(system); },
    page: (system) => { calls.pages.push(system); return `Body written from ${calls.pages.length} prompt(s).`; },
  });
  return calls;
}

/** Who should own a regenerated page after an emptied source dropped it. */
export interface ExpectedOwnership {
  /** The source that completed empty. */
  readonly emptied: string;
  /** The only source that should own the page. */
  readonly owner: string;
  /** The page's slug. */
  readonly slug: string;
}

/** The page is live and owned by `owner` alone; the emptied source owns nothing; nothing is frozen. */
export function expectOwnedBy(page: ReturnType<typeof parseFrontmatter>, state: WikiState, expected: ExpectedOwnership): void {
  expect(page.meta.orphaned).not.toBe(true);
  expect(page.meta.sources).toEqual([expected.owner]);
  expect(state.sources[expected.emptied]!.concepts).toEqual([]);
  expect(state.sources[expected.owner]!.concepts).toEqual([expected.slug]);
  expect(state.frozenSlugs ?? []).toEqual([]);
}

/** This run sent exactly one page prompt, a clean rebuild (no old page), and left the page owned as expected. */
export function expectCleanRebuildOwnedBy(
  calls: ProviderCalls, page: ReturnType<typeof parseFrontmatter>, state: WikiState, expected: ExpectedOwnership,
): void {
  expect(calls.pages).toHaveLength(1);
  expect(calls.pages[0]).not.toContain(EXISTING_PAGE_MARKER);
  expectOwnedBy(page, state, expected);
}

/** One test file's project, with source writes and page reads bound to it. */
export interface EmptyExtractionProject {
  readonly ctx: CompileProjectCtx;
  /** Write one source naming `concepts` (or a marker) on its `Concepts:` line. */
  writeSource(file: string, concepts: string): Promise<void>;
  /** Read one concept page's frontmatter and body. */
  readPage(slug: string): Promise<ReturnType<typeof parseFrontmatter>>;
}

/** Register a compile project whose `a.md` names `Solo Idea`. */
export function useEmptyExtractionProject(dirSuffix: string): EmptyExtractionProject {
  const ctx = useCompileProject({ dirSuffix, sourceFile: "a.md", sourceContent: "# A\n\nConcepts: Solo Idea\n" });
  return {
    ctx,
    writeSource: (file, concepts) => writeFile(path.join(ctx.dir, "sources", file), `# ${file}\n\nConcepts: ${concepts}\n`, "utf-8"),
    readPage: async (slug) => parseFrontmatter(await readFile(path.join(ctx.dir, "wiki", "concepts", `${slug}.md`), "utf-8")),
  };
}

/** A plain compile of `dir` schedules nothing and calls no model; a forced rebuild of `file` then extracts it once, with no error. */
export async function expectPlainSkipsForcedRuns(dir: string, calls: ProviderCalls, file: string): Promise<void> {
  calls.extractions.length = 0;
  expect((await compileAndReport(dir)).compiled).toBe(0);
  expect(calls.extractions).toEqual([]);
  expect(await compileAndReport(dir, { rebuildSources: [file] })).toMatchObject({ compiled: 1, errors: [] });
  expect(calls.extractions).toHaveLength(1);
}

/** Forbid every model call and drop the credential, so a dry run that reaches either fails loudly. */
export function forbidModelAndCredential(): void {
  for (const method of ["toolCall", "complete"] as const) {
    mocked(AnthropicProvider.prototype[method]).mockImplementation(async () => { throw new Error("a dry run called the model"); });
  }
  delete process.env.ANTHROPIC_API_KEY;
}
