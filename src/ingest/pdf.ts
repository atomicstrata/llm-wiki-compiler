/**
 * PDF ingestion module.
 *
 * Reads PDF bytes with the pdf-parse v2 PDFParse class, extracts the text
 * content via getText() and the document metadata via getInfo(). The title
 * comes from the PDF's Info dictionary when present, falling back to a
 * caller-supplied name (the filename for local files, the URL path for web
 * documents). Pages are joined into a single markdown body, and words split by a
 * hyphen at a line end are put back together.
 *
 * The byte-level extractor is shared by local `.pdf` ingestion and by web
 * ingestion of URLs that serve a PDF, so both paths parse identically and both
 * release the parser's worker state.
 *
 * pdf-parse (and its transitive pdfjs-dist) is imported dynamically so the
 * cost of loading the PDF parser is only paid when a PDF is actually being
 * ingested — `node dist/cli.js --help` and every other non-PDF code path
 * stays lean.
 */

import { readFile } from "fs/promises";
import { joinLineEndHyphens } from "./line-end-hyphens.js";
import { titleFromFilename, type IngestedSource } from "./shared.js";

/** The header marker that identifies PDF data (`%PDF-` followed by the version). */
const PDF_SIGNATURE = "%PDF-";

/**
 * How far into a body to look for the signature. Detection is deliberately
 * tolerant: real servers prepend BOMs or whitespace, so the marker is accepted
 * anywhere within the first 1024 bytes. This is a practical heuristic, not a
 * claim that the PDF specification permits arbitrary leading bytes.
 */
const PDF_SIGNATURE_WINDOW_BYTES = 1024;

/** The `-- N of M --` separators pdf-parse inserts between pages; not document text. */
const PAGE_MARKER_LINES = /^-- \d+ of \d+ --$/gm;

/**
 * Whether `bytes` carry the PDF header signature.
 *
 * @param bytes - The body to inspect.
 * @param anywhereInWindow - Accept the signature anywhere in the first
 *   {@link PDF_SIGNATURE_WINDOW_BYTES} bytes (tolerant detection). When false the
 *   signature must open the body (after optional whitespace or a BOM), which
 *   avoids mistaking a text page that merely mentions `%PDF-` for a PDF.
 */
export function hasPdfSignature(bytes: Uint8Array, anywhereInWindow: boolean): boolean {
  const window = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, PDF_SIGNATURE_WINDOW_BYTES));
  const head = window.toString("latin1");
  return anywhereInWindow ? head.includes(PDF_SIGNATURE) : head.replace(/^(\xEF\xBB\xBF|\s)+/, "").startsWith(PDF_SIGNATURE);
}

/** Extract the title from PDF metadata or fall back to the filename. */
export function resolveTitle(filePath: string, info: unknown): string {
  if (info && typeof info === "object") {
    const titleField = (info as Record<string, unknown>)["Title"];
    if (typeof titleField === "string" && titleField.trim().length > 0) {
      return titleField.trim();
    }
  }
  return titleFromFilename(filePath);
}

/** The refusal for a PDF whose pages hold no text. */
function noTextError(title: string, pages: number): Error {
  return new Error(
    `PDF "${title}" has no extractable text layer (${pages} page(s)); ` +
      "it is probably scanned images, and OCR is not available in this ingester.",
  );
}

/**
 * Extract text and title from PDF bytes.
 *
 * @param data - The complete PDF file contents.
 * @param fallbackName - Path or URL path whose basename titles the document
 *   when its Info dictionary has no usable Title.
 * @returns The document title and its extracted text content.
 * @throws When pdf-parse cannot parse the bytes.
 */
export async function extractPdf(data: Uint8Array, fallbackName: string): Promise<IngestedSource> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data });

  try {
    // Sequential calls are required: pdfjs-dist's LoopbackPort.postMessage
    // uses structuredClone internally; concurrent calls cause a DataCloneError
    // when the port tries to transfer the same underlying state simultaneously.
    const textResult = await parser.getText();
    const infoResult = await parser.getInfo();

    const title = resolveTitle(fallbackName, infoResult.info);
    const content = joinLineEndHyphens(textResult.text).trim();
    if (content.replace(PAGE_MARKER_LINES, "").trim().length === 0) {
      throw noTextError(title, textResult.total);
    }
    return { title, content };
  } finally {
    await parser.destroy();
  }
}

/**
 * Read PDF bytes with the user's own Docling, which keeps tables as tables. The
 * title comes from the PDF as in {@link extractPdf}, so choosing another reader
 * updates the same source instead of adding a second one.
 * @throws When Docling is missing, fails or skips pages, or no page holds any text.
 */
async function extractPdfWithDocling(data: Uint8Array, fallbackName: string): Promise<IngestedSource> {
  const { convertWithDocling } = await import("./docling/program.js");
  const { renderDoclingDocument } = await import("./docling/document.js");
  const { PDFParse } = await import("pdf-parse");
  const { content, pages, hasText } = renderDoclingDocument(await convertWithDocling(data));
  // Read last, because the parser takes the bytes over.
  const parser = new PDFParse({ data });
  try {
    const { info, total } = await parser.getInfo();
    if (pages !== total) throw new Error(`Docling read ${pages} of the ${total} pages of this PDF, so nothing was saved.`);
    const title = resolveTitle(fallbackName, info);
    if (!hasText) throw noTextError(title, pages);
    return { title, content };
  } finally {
    await parser.destroy();
  }
}

/** The other program that can read a PDF, when asked for. */
export type PdfReader = "docling";

/**
 * Ingest a local PDF file and return its text content with the document title.
 *
 * @param filePath - Absolute or relative path to a .pdf file.
 * @param reader - Another reader to use instead of the built-in one.
 * @returns An object with the document title and extracted text content.
 * @throws On read failure or unparseable PDF.
 */
export default async function ingestPdf(filePath: string, reader?: PdfReader): Promise<IngestedSource> {
  const data = new Uint8Array(await readFile(filePath));
  return reader === "docling" ? extractPdfWithDocling(data, filePath) : extractPdf(data, filePath);
}
