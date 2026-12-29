/**
 * @file test/viewer-pdf-pages.test.ts
 * @description A cited line range is traced to its PDF page through the page
 * lines ingest saves, and nothing is claimed when those lines do not count up
 * cleanly. The first test reads a real three-page PDF through ingest, so a change
 * in what the PDF library writes between pages is noticed here.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildDocument, ingestSource } from "../src/commands/ingest.js";
// @ts-expect-error -- viewer scripts are plain JavaScript without type declarations.
import { pdfPagesOf } from "../src/viewer/assets/viewer-pdf-pages.js";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";
import { pagedPdf } from "./fixtures/paged-pdf.js";

const roots = managedTempRoots();
afterEach(() => roots.cleanup());

const HEAD = ["---", "title: Report", "---", ""];
/** A saved source: frontmatter on lines 1-3, then the body from line 5. */
const saved = (...body: string[]): string[] => [...HEAD, ...body];
const page = (first: number, last: number, total: number) => ({ first, last, total });

describe("the PDF page of a cited line", () => {
  it("is right for every page of a PDF read by ingest", async () => {
    const root = await roots.create("pdf-pages");
    const file = path.join(root, "report.pdf");
    const texts = ["North pier needs new piles", "South pier passed inspection", "Budget is approved for spring"];
    await writeFile(file, pagedPdf(texts));
    await ingestSource(root, file);
    const lines = (await readFile(path.join(root, "sources/report.md"), "utf-8")).split("\n");
    for (const [index, text] of texts.entries()) {
      const line = lines.findIndex((candidate) => candidate.includes(text)) + 1;
      expect(line).toBeGreaterThan(0);
      expect(pdfPagesOf(lines, "pdf", line, line)).toEqual(page(index + 1, index + 1, 3));
    }
  });

  it("covers a range across pages, and counts a page's own marker line as part of it", () => {
    const lines = saved("one", "-- 1 of 3 --", "two", "-- 2 of 3 --", "three", "-- 3 of 3 --");
    expect(pdfPagesOf(lines, "pdf", 5, 9)).toEqual(page(1, 3, 3));
    expect(pdfPagesOf(lines, "pdf", 6, 6)).toEqual(page(1, 1, 3));
    expect(pdfPagesOf(lines, "pdf", 7, 7)).toEqual(page(2, 2, 3));
  });

  it("is not guessed when the PDF's text looks like a page line and the real one was cut off", async () => {
    const root = await roots.create("pdf-pages-cut");
    const file = path.join(root, "report.pdf");
    const lookalike = "-- 1 of 2 --) Tj 0 -40 Td (Still on the first page of the report";
    await writeFile(file, pagedPdf([lookalike, "Second page"]));
    process.env.LLMWIKI_MAX_SOURCE_CHARS = "50";
    try { await ingestSource(root, file); } finally { delete process.env.LLMWIKI_MAX_SOURCE_CHARS; }
    const lines = (await readFile(path.join(root, "sources/report.md"), "utf-8")).split("\n");
    const cited = lines.findIndex((line) => line.startsWith("Still on")) + 1;
    expect(lines.indexOf("-- 1 of 2 --")).toBeGreaterThan(0);
    expect(cited).toBeGreaterThan(0);
    expect(pdfPagesOf(lines, "pdf", cited, cited)).toBeUndefined();
  });

  it("is not claimed for a source that only mentions a PDF in its title", () => {
    const text = buildDocument("Example\nretrieval:\n  format: pdf\nDetails", "notes.txt", { content: "Example\n-- 1 of 1 --", truncated: false, originalChars: 20 }, "file");
    const lines = text.split("\n");
    const cited = lines.lastIndexOf("Example") + 1;
    expect(pdfPagesOf(lines, "file", cited, cited)).toBeUndefined();
    expect(pdfPagesOf(lines, "web", cited, cited)).toBeUndefined();
  });

  it.each<[string, string, string[], number]>([
    ["a source that is not a PDF", "file", saved("one", "-- 1 of 1 --"), 5],
    ["a page line repeated in the text", "pdf", saved("-- 1 of 2 --", "one", "-- 1 of 2 --", "two", "-- 2 of 2 --"), 8],
    ["page lines out of order", "pdf", saved("one", "-- 2 of 2 --", "two", "-- 1 of 2 --"), 5],
    ["a missing page line", "pdf", saved("one", "-- 1 of 3 --", "three", "-- 3 of 3 --"), 7],
    ["page lines that disagree on the total", "pdf", saved("one", "-- 1 of 2 --", "two", "-- 2 of 9 --"), 7],
    ["no page lines", "pdf", saved("one"), 5],
    ["a line in the frontmatter", "pdf", saved("one", "-- 1 of 1 --"), 2],
    ["a line after the last page", "pdf", saved("one", "-- 1 of 1 --", "after"), 7],
    ["text without its last page line", "pdf", saved("one", "-- 1 of 3 --", "two", "-- 2 of 3 --"), 5],
    ["text marked as cut off", "pdf", ["---", "truncated: true", "---", "one", "-- 1 of 1 --"], 4],
  ])("is not claimed for %s", (_case, sourceType, lines, line) => {
    expect(pdfPagesOf(lines, sourceType, line, line)).toBeUndefined();
  });
});
