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
    // Not 0xfe 0xff: that is a UTF-16 byte-order mark.
    const invalidUtf8 = Buffer.from(Array.from({ length: 64 }, (_, i) => (i % 2 ? 0xff : 0xfd)));
    const url = await serveOne({ headers: { "content-type": "text/html" }, body: invalidUtf8 });
    await expect(ingestWeb(url)).rejects.toThrow(/Binary response/);
  });

  it("rejects a body labelled as HTML that contains NUL bytes", async () => {
    const withNul = Buffer.from(`${ARTICLE_HTML.slice(0, 200)}\u0000\u0000${ARTICLE_HTML.slice(200)}`, "utf-8");
    const url = await serveOne({ headers: { "content-type": "text/html" }, body: withNul });
    await expect(ingestWeb(url)).rejects.toThrow(/Binary response/);
  });
});

describe("web ingestion reads HTML in the encoding the response declares", () => {
  /** The article with `encoded` as its first paragraph and `meta` in its head. */
  function articleWith(encoded: Buffer, meta = ""): Buffer {
    const [head, rest] = ARTICLE_HTML.replace("<head>", `<head>${meta}`).split("<p>This article");
    return Buffer.concat([Buffer.from(`${head}<p>`), encoded, Buffer.from(` This article${rest}`)]);
  }

  // "Привет, мир" in windows-1251 and "日本語の記事" in Shift_JIS.
  const RUSSIAN = Buffer.from("cff0e8e2e5f22c20ece8f0", "hex");
  const JAPANESE = Buffer.from("93fa967b8cea82cc8b4c8e96", "hex");

  it.each([
    ["the Content-Type header", "text/html; charset=windows-1251", articleWith(RUSSIAN), "Привет, мир"],
    ["a meta charset tag", "text/html", articleWith(JAPANESE, '<meta charset="Shift_JIS">'), "日本語の記事"],
    [
      "a meta http-equiv tag", "text/html",
      articleWith(JAPANESE, '<meta http-equiv="Content-Type" content="text/html; charset=shift_jis">'), "日本語の記事",
    ],
  ])("declared by %s", async (_where, contentType, body, expected) => {
    const result = await ingestWeb(await serveOne({ headers: { "content-type": contentType }, body }));
    expect(result.content).toContain(expected);
    expect(result.meta.retrieval.contentType).toBe("text/html");
  });

  const REAL_META = '<meta charset="windows-1251">';
  it.each([
    ["in a comment", `<!-- <meta charset="windows-1252"> -->${REAL_META}`],
    ["in another meta tag's content", `<meta name="description" content="About charset=windows-1252">${REAL_META}`],
    ["in another tag's attribute", `<link title='<meta charset="windows-1252">'>${REAL_META}`],
    ["of an unknown encoding", `<meta charset="no-such-charset">${REAL_META}`],
    ["of UTF-16, which the tag itself rules out", `<meta charset="utf-16">${REAL_META}`],
  ])("skips a charset %s", async (_where, meta) => {
    const url = await serveOne({ headers: { "content-type": "text/html" }, body: articleWith(RUSSIAN, meta) });
    expect((await ingestWeb(url)).content).toContain("Привет, мир");
  });

  it("falls through to the meta tag when the header names an unusable encoding", async () => {
    for (const charset of ["no-such-charset", "utf-16"]) {
      const headers = { "content-type": `text/html; charset=${charset}` };
      const url = await serveOne({ headers, body: articleWith(RUSSIAN, REAL_META) });
      expect((await ingestWeb(url)).content).toContain("Привет, мир");
    }
  });

  it("reads UTF-16 in the order of its byte-order mark, and refuses it when the order is unknown", async () => {
    const headers = { "content-type": "text/html; charset=utf-16" };
    const littleEndian = Buffer.from(`\uFEFF${ARTICLE_HTML.replace("This article", "日本語の記事 This article")}`, "utf16le");
    const bigEndian = Buffer.from(littleEndian).swap16();
    for (const body of [littleEndian, bigEndian]) {
      expect((await ingestWeb(await serveOne({ headers, body }))).content).toContain("日本語の記事");
    }
    const unmarked = await serveOne({ headers, body: bigEndian.subarray(2) });
    await expect(ingestWeb(unmarked)).rejects.toThrow(/Binary response/);
  });

  it("keeps valid UTF-8 whatever its label, and falls back to UTF-8 for an unknown one", async () => {
    const mislabelled = articleWith(Buffer.from("Привет, мир"));
    const unknown = articleWith(Buffer.concat([Buffer.from("Привет, мир"), Buffer.from([0xff])]));
    for (const [charset, body] of [["iso-8859-1", mislabelled], ["no-such-charset", unknown]] as const) {
      const url = await serveOne({ headers: { "content-type": `text/html; charset=${charset}` }, body });
      expect((await ingestWeb(url)).content).toContain("Привет, мир");
    }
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
