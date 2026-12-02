/**
 * Web URL ingestion module.
 *
 * Fetches a URL once and routes the body by what it actually is:
 *
 * - HTML (or other text markup) goes through Mozilla Readability and Turndown
 *   (see web-markdown.ts). Relative links resolve against the URL the page was
 *   finally served from, not the requested URL, so a redirect to another host
 *   no longer produces links on the wrong host.
 * - PDF documents (by media type or `%PDF-` signature) go through the same
 *   pdf-parse extractor as local `.pdf` files instead of being decoded as text.
 * - Anything else is rejected with its media type rather than saved as text.
 *
 * The requested URL stays the source's identity (`source` in frontmatter); the
 * final URL, media type and extractor used are returned as a `retrieval`
 * record that `llmwiki ingest` merges into the saved frontmatter.
 *
 * Throws descriptive errors on network failures, unsupported or binary
 * bodies, pages that are only a login/sign-up prompt, and pages that cannot
 * be parsed into readable content.
 */

import { extractPdf } from "./pdf.js";
import type { IngestedSource } from "./shared.js";
import { htmlToReadableMarkdown } from "./web-markdown.js";
import {
  assertNotAccessPrompt,
  classifyWebBody,
  decodeHtmlBody,
  mediaTypeOf,
  type WebDocumentFormat,
} from "./web-response.js";

/** How a web source was retrieved, persisted alongside its content. */
export interface WebRetrievalRecord {
  /** URL the body was finally served from, after any redirects. */
  finalUrl: string;
  /** Media type of the response (Content-Type without parameters), or null when absent. */
  contentType: string | null;
  /** Extractor the body was routed to. */
  format: WebDocumentFormat;
}

/** Web ingestion result: readable content plus its retrieval record. */
export interface WebIngestResult extends IngestedSource {
  meta: { retrieval: WebRetrievalRecord };
}

/** Fetch a URL, failing on non-success HTTP statuses. */
async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  return response;
}

/**
 * Name that titles a URL-served PDF without a metadata title: the last path
 * segment, with `.pdf` ensured so only that suffix is stripped later (a path
 * like `/pdf/2512.24601` must keep its dotted identifier).
 */
function pdfFallbackName(finalUrl: string): string {
  const segment = decodeSegment(new URL(finalUrl).pathname.split("/").filter(Boolean).at(-1) ?? "document");
  return /\.pdf$/i.test(segment) ? segment : `${segment}.pdf`;
}

/** Percent-decode a path segment; a malformed escape (e.g. `%ZZ`) keeps the literal segment. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    // Permitted: URIError only means the escape is malformed; the literal text still names the document.
    return segment;
  }
}

/** Extract readable content from an HTML body served from `finalUrl`. */
async function extractHtml(bytes: Uint8Array, mediaType: string | null, finalUrl: string): Promise<IngestedSource> {
  const html = decodeHtmlBody(bytes, mediaType, finalUrl);
  const { title, markdown } = await htmlToReadableMarkdown(html, finalUrl);
  assertNotAccessPrompt(markdown, finalUrl);
  return { title, content: markdown };
}

/**
 * Ingest a web URL and return its content as markdown.
 * @param url - The URL to fetch and convert.
 * @returns The extracted title, markdown content and retrieval record.
 * @throws On network failure, unsupported or unreadable content.
 */
export default async function ingestWeb(url: string): Promise<WebIngestResult> {
  const response = await fetchOk(url);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const finalUrl = response.url || url;
  const contentType = mediaTypeOf(response.headers.get("content-type"));
  const format = classifyWebBody(bytes, contentType, finalUrl);
  const { title, content } =
    format === "pdf" ? await extractPdf(bytes, pdfFallbackName(finalUrl)) : await extractHtml(bytes, contentType, finalUrl);
  return { title, content, meta: { retrieval: { finalUrl, contentType, format } } };
}
