/**
 * @file test/ingest-web-routing.test.ts
 * @description Web ingestion routes each fetched body by what it is.
 *
 * Regression for the Wisdom native-ingestion baseline (2026-10-24): URLs that
 * served PDFs were decoded as UTF-8 and fed to Readability, which either
 * crashed (arXiv PDF: "Maximum call stack size exceeded") or saved raw PDF
 * object syntax as a "successful" source (two other PDFs). Bodies are now
 * routed by media type and `%PDF-` signature before any text decoding, and
 * unreadable bodies are rejected instead of saved. All bodies are synthetic
 * and served locally; see test/fixtures/web-ingest-server.ts.
 */

import { describe, it, expect, afterEach } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ingestLocalWeb from "../src/ingest/web.js";
import { parseFrontmatter } from "../src/utils/markdown.js";
// @ts-expect-error -- viewer scripts are plain JavaScript without type declarations.
import { pdfPagesOf } from "../src/viewer/assets/viewer-pdf-pages.js";
import { runCLI, expectCLIExit } from "./fixtures/run-cli.js";
import { minimalPdf, serveRoutes, type CannedResponse } from "./fixtures/web-ingest-server.js";

const ARTICLE_HTML = `<!doctype html><html><head><title>Routing Article</title></head><body><article>
<h1>Routing Article</h1><p>This article explains how documents are routed to the right extractor
before any text decoding, so that binary formats never reach the HTML parser.</p>
<p>A second paragraph keeps the page long enough to look like real prose to Readability.</p>
</article></body></html>`;

/** Only the fixture origin is trusted for each local request. */
function ingestWeb(url: string) {
  return ingestLocalWeb(url, [new URL(url).origin]);
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length) await closers.pop()!(); });

/** Serve one route at /doc and return its URL. */
async function serveOne(route: CannedResponse): Promise<string> {
  const server = await serveRoutes({ "/papers/doc": route });
  closers.push(server.close);
  return `${server.ipBase}/papers/doc`;
}

describe("web ingestion routes PDF bodies to the PDF extractor", () => {
  it("extracts text from a body served as application/pdf", async () => {
    const url = await serveOne({ headers: { "content-type": "application/pdf" }, body: minimalPdf("Routed PDF text", "Routed Paper") });
    const result = await ingestWeb(url);
    expect(result.content).toContain("Routed PDF text");
    expect(result.content).not.toContain("%PDF");
    expect(result.content).not.toContain("endobj");
    expect(result.title).toBe("Routed Paper");
    expect(result.meta.retrieval).toEqual({ finalUrl: url, contentType: "application/pdf", format: "pdf" });
  });

  it("detects a PDF mislabelled as octet-stream or text/html by its signature", async () => {
    for (const contentType of ["application/octet-stream", "text/html; charset=utf-8"]) {
      const url = await serveOne({ headers: { "content-type": contentType }, body: minimalPdf("Signature routed") });
      const result = await ingestWeb(url);
      expect(result.content).toContain("Signature routed");
      expect(result.meta.retrieval.format).toBe("pdf");
    }
  });

  it("titles an untitled URL PDF from its last path segment, keeping dotted identifiers", async () => {
    const server = await serveRoutes({ "/pdf/2512.24601": { headers: { "content-type": "application/pdf" }, body: minimalPdf("Dotted id") } });
    closers.push(server.close);
    const result = await ingestWeb(`${server.ipBase}/pdf/2512.24601`);
    expect(result.title).toBe("2512.24601");
  });

  it("keeps a malformed percent escape literally when naming an untitled URL PDF", async () => {
    const server = await serveRoutes({ "/paper%ZZ.pdf": { headers: { "content-type": "application/pdf" }, body: minimalPdf("Escaped name") } });
    closers.push(server.close);
    const result = await ingestWeb(`${server.ipBase}/paper%ZZ.pdf`);
    expect(result.content).toContain("Escaped name");
    expect(result.title).toBe("paper%ZZ");
  });

});

describe("web ingestion refuses unreadable PDF bodies", () => {
  it("fails clearly for a PDF without a text layer instead of saving page markers", async () => {
    const url = await serveOne({ headers: { "content-type": "application/pdf" }, body: minimalPdf() });
    await expect(ingestWeb(url)).rejects.toThrow(/no extractable text layer/);
  });

  it("fails for a malformed PDF body rather than saving it as text", async () => {
    const url = await serveOne({ headers: { "content-type": "application/pdf" }, body: Buffer.from("%PDF-1.7\n\x00\x01 not really a pdf", "latin1") });
    await expect(ingestWeb(url)).rejects.toThrow();
  });
});

describe("web ingestion keeps HTML on the HTML path and rejects unreadable bodies", () => {
  it("treats an HTML page that merely mentions %PDF- as HTML", async () => {
    const html = ARTICLE_HTML.replace("<h1>Routing Article</h1>", "<h1>Routing Article</h1><p>Every PDF begins with %PDF-1.7.</p>");
    const url = await serveOne({ headers: { "content-type": "text/html; charset=utf-8" }, body: html });
    const result = await ingestWeb(url);
    expect(result.meta.retrieval.format).toBe("html");
    expect(result.content).toContain("routed to the right extractor");
  });

  it("rejects a non-document media type with that type in the message", async () => {
    const url = await serveOne({ headers: { "content-type": "image/png" }, body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) });
    await expect(ingestWeb(url)).rejects.toThrow(/Unsupported content type .*image\/png/);
  });

  it("rejects a body labelled as HTML that is not valid UTF-8 text", async () => {
    const invalidUtf8 = Buffer.from(Array.from({ length: 64 }, (_, i) => (i % 2 ? 0xff : 0xfe)));
    const url = await serveOne({ headers: { "content-type": "text/html" }, body: invalidUtf8 });
    await expect(ingestWeb(url)).rejects.toThrow(/Binary response/);
  });

  it("rejects a body labelled as HTML that contains NUL bytes", async () => {
    const withNul = Buffer.from(`${ARTICLE_HTML.slice(0, 200)}\u0000\u0000${ARTICLE_HTML.slice(200)}`, "utf-8");
    const url = await serveOne({ headers: { "content-type": "text/html" }, body: withNul });
    await expect(ingestWeb(url)).rejects.toThrow(/Binary response/);
  });
});

describe("the real CLI saves a URL-served PDF with retrieval provenance", () => {
  it("writes extracted text, the requested URL as source and a pdf retrieval record", async () => {
    const url = await serveOne({ headers: { "content-type": "application/pdf" }, body: minimalPdf("CLI routed PDF", "CLI Paper") });
    const cwd = await mkdtemp(path.join(tmpdir(), "ingest-web-pdf-"));
    closers.push(() => rm(cwd, { recursive: true, force: true }));
    expectCLIExit(await runCLI(["ingest", url, "--allow-private-origin", new URL(url).origin], cwd), 0);
    const [file] = await readdir(path.join(cwd, "sources"));
    const saved = await readFile(path.join(cwd, "sources", file), "utf-8");
    const { meta, body } = parseFrontmatter(saved);
    expect(body).toContain("CLI routed PDF");
    expect(body).not.toContain("%PDF");
    expect(meta).toMatchObject({ title: "CLI Paper", source: url, sourceType: "web" });
    expect(meta.retrieval).toEqual({ finalUrl: url, contentType: "application/pdf", format: "pdf" });
    const lines = saved.split("\n");
    const cited = lines.findIndex((line) => line.includes("CLI routed PDF")) + 1;
    expect(pdfPagesOf(lines, "web", cited, cited)).toEqual({ first: 1, last: 1, total: 1 });
  }, 60_000);
});
