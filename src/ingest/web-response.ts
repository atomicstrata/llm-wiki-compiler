/**
 * Classification and validation of fetched web responses.
 *
 * Web ingestion used to decode every response body as UTF-8 text and hand it
 * to the HTML pipeline. A PDF served from a URL then reached Readability as
 * binary garbage: it either crashed the parser or was saved as megabytes of
 * PDF object syntax that looked like a successful ingest. This module decides,
 * from the response's media type and its leading bytes, which extractor a body
 * belongs to before any text decoding happens, and rejects bodies no extractor
 * can read instead of saving them.
 *
 * It also recognises one clearly invalid extraction result: a page whose
 * readable text is nothing but a short login/sign-up prompt. Such a page is
 * reported as an access prompt rather than saved as the source's content. The
 * check is deliberately narrow (short text AND prompt labels from several
 * families AND almost no other prose) so articles and help pages that discuss
 * logging in are unaffected; it makes no claim about why the prompt was served.
 */

import { hasPdfSignature } from "./pdf.js";

/** The extractor a fetched body is routed to. */
export type WebDocumentFormat = "html" | "pdf";

/** Media types that are PDF documents regardless of their bytes' signature. */
const PDF_MEDIA_TYPES = new Set(["application/pdf", "application/x-pdf"]);

/** Non-`text/*` media types whose bodies are markup the HTML pipeline reads. */
const MARKUP_MEDIA_TYPES = new Set(["application/xhtml+xml", "application/xml"]);

/** Leading characters inspected when deciding whether decoded text is really binary. */
const BINARY_SNIFF_CHARS = 4096;

/**
 * Share of U+FFFD replacement characters above which decoded "text" is treated
 * as binary. Genuine UTF-8 pages have none; a mis-labelled binary has many.
 */
const MAX_REPLACEMENT_CHAR_RATIO = 0.01;

/** Readable text at or above this length is never treated as an access prompt. */
const ACCESS_PROMPT_MAX_TEXT_CHARS = 1000;

/**
 * Distinct families of login/sign-up calls to action. Two or more must appear
 * in short label-like lines (buttons, links, headings), not merely in prose.
 */
const ACCESS_PROMPT_PATTERNS: readonly RegExp[] = [
  /\b(log ?in|sign ?in)\b/i,
  /\b(sign ?up|join now|create (an )?account)\b/i,
  /\bcontinue with (phone|google|apple|email|facebook)\b/i,
];
const MIN_ACCESS_PROMPT_FAMILIES = 2;

/** A line this short (visible characters) reads as a button, link or heading label. */
const MAX_LABEL_LINE_CHARS = 80;

/** A line with at least this many words, and no call to action, counts as prose. */
const MIN_PROSE_LINE_WORDS = 8;

/** Pages with at least this much non-prompt prose are content, whatever their prompts. */
const MIN_CONTENT_PROSE_CHARS = 300;

/**
 * Below {@link MIN_CONTENT_PROSE_CHARS}, a page is still content when its prose
 * outweighs its prompt labels by this factor (a short help page with "Sign in"
 * and "Sign up" headings); a prompt page's labels dominate its text.
 */
const MIN_PROSE_TO_PROMPT_RATIO = 4;

/** Lower-cased media type of a Content-Type header, without parameters. */
export function mediaTypeOf(contentTypeHeader: string | null): string | null {
  const essence = contentTypeHeader?.split(";")[0]?.trim().toLowerCase();
  return essence ? essence : null;
}

/** Whether a media type names text or markup the HTML pipeline can read. */
function isTextualMediaType(mediaType: string | null): boolean {
  return mediaType === null || mediaType.startsWith("text/") || MARKUP_MEDIA_TYPES.has(mediaType);
}

/**
 * Decide which extractor reads a fetched body.
 *
 * A PDF media type, or a PDF signature, routes to the PDF extractor even when
 * the server mislabels the body. A body labelled as text counts as a PDF only
 * when the signature opens it; an unlabelled or binary-labelled body may carry
 * it anywhere in the first 1024 bytes (tolerant detection). Other textual media types (or
 * none) route to HTML.
 *
 * @throws When the body is neither a PDF nor a textual document.
 */
export function classifyWebBody(bytes: Uint8Array, mediaType: string | null, url: string): WebDocumentFormat {
  if (mediaType !== null && PDF_MEDIA_TYPES.has(mediaType)) return "pdf";
  const isTextual = isTextualMediaType(mediaType);
  if (hasPdfSignature(bytes, !isTextual || mediaType === null)) return "pdf";
  if (isTextual) return "html";
  throw new Error(
    `Unsupported content type from ${url}: ${mediaType} (${bytes.byteLength} bytes). ` +
      "Web ingestion reads HTML pages and PDF documents only.",
  );
}

/** The `charset` parameter of a Content-Type header, or of a `<meta>` tag that carries one. */
const HEADER_CHARSET_PATTERN = /;\s*charset\s*=\s*["']?([^\s"';]+)/i;
const META_CHARSET_PATTERN = /<meta\s[^>]*?charset\s*=\s*["']?\s*([^\s"'/>;]+)/i;

/** Bytes searched for a `<meta>` charset, the HTML standard's prescan window. */
const META_CHARSET_WINDOW_BYTES = 1024;

/** Decoder for the encoding a body declares (header first, then `<meta>`); UTF-8 when absent or unknown. */
function declaredDecoder(bytes: Uint8Array, contentTypeHeader: string | null): TextDecoder {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, META_CHARSET_WINDOW_BYTES));
  const label = contentTypeHeader?.match(HEADER_CHARSET_PATTERN)?.[1] ?? head.match(META_CHARSET_PATTERN)?.[1];
  try {
    return new TextDecoder(label ?? "utf-8");
  } catch {
    // Permitted: RangeError only means the label names no known encoding.
    return new TextDecoder("utf-8");
  }
}

/** Text of an HTML body: UTF-8 whenever the bytes are valid UTF-8, whatever their label, else the declared encoding. */
function decodeDeclaredText(bytes: Uint8Array, contentTypeHeader: string | null): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return declaredDecoder(bytes, contentTypeHeader).decode(bytes);
  }
}

/**
 * Decode an HTML body. Valid UTF-8 is read as UTF-8; any other body uses the
 * encoding it declares, or UTF-8 with replacement when it declares none
 * (invalid sequences become U+FFFD). A leading BOM is removed. Then apply a
 * heuristic sniff that refuses bodies that look binary despite a textual label.
 *
 * @param contentTypeHeader - The response's Content-Type header, parameters included.
 * @throws When the decoded sample contains NUL characters or many replacement characters.
 */
export function decodeHtmlBody(bytes: Uint8Array, contentTypeHeader: string | null, url: string): string {
  const text = decodeDeclaredText(bytes, contentTypeHeader);
  const sample = text.slice(0, BINARY_SNIFF_CHARS);
  const replacementChars = sample.split("�").length - 1;
  if (sample.includes("\u0000") || replacementChars / Math.max(sample.length, 1) > MAX_REPLACEMENT_CHAR_RATIO) {
    throw new Error(
      `Binary response from ${url} labelled ${mediaTypeOf(contentTypeHeader) ?? "without a content type"}: ` +
        "the body is not readable text, so it was not converted.",
    );
  }
  return text;
}

/** Markdown with link and image syntax reduced to the visible text. */
function visibleText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether a line is a short label carrying a login/sign-up call to action. */
function isPromptLabel(line: string): boolean {
  return line.length <= MAX_LABEL_LINE_CHARS && ACCESS_PROMPT_PATTERNS.some((pattern) => pattern.test(line));
}

/**
 * Reject an extraction that is only a short login/sign-up prompt: little
 * visible text, prompt labels from at least two families, and prose that is
 * both scarce and outweighed by those labels. Help pages that explain signing
 * in or up in sentences are kept.
 *
 * @throws When the page reads as a login/sign-up prompt rather than content.
 */
export function assertNotAccessPrompt(markdown: string, url: string): void {
  const text = visibleText(markdown);
  if (text.length >= ACCESS_PROMPT_MAX_TEXT_CHARS) return;
  const lines = markdown.split("\n").map(visibleText).filter((line) => line.length > 0);
  const labels = lines.filter(isPromptLabel);
  const families = ACCESS_PROMPT_PATTERNS.filter((pattern) => labels.some((line) => pattern.test(line))).length;
  if (families < MIN_ACCESS_PROMPT_FAMILIES) return;
  const proseChars = lines
    .filter((line) => !isPromptLabel(line) && line.split(" ").length >= MIN_PROSE_LINE_WORDS)
    .reduce((sum, line) => sum + line.length, 0);
  const promptChars = labels.reduce((sum, line) => sum + line.length, 0);
  if (proseChars >= MIN_CONTENT_PROSE_CHARS || proseChars >= MIN_PROSE_TO_PROMPT_RATIO * promptChars) return;
  throw new Error(
    `Access prompt instead of content from ${url}: the readable page is a ${text.length}-character ` +
      "login/sign-up prompt. The wanted content may need a signed-in or browser-rendered view; " +
      "it was not saved.",
  );
}
