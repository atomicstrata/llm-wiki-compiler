/**
 * HTML → Markdown conversion for web ingestion.
 *
 * Mozilla Readability selects a page's main content and Turndown converts it
 * to Markdown. Their defaults lost structure that real sources depend on, so
 * this module adds a small, deterministic set of corrections:
 *
 * - Heading wrappers. Some sites (MediaWiki's `div.mw-heading`) wrap each
 *   section heading in a div together with an "[edit]" link. Readability's
 *   link-density cleanup removes the whole wrapper, so every section heading
 *   disappeared. A wrapper holding only the heading and recognized heading
 *   controls is replaced by its heading before Readability runs.
 * - Recognized pages (web-site-rules.ts): Hugging Face repository tree pages
 *   yield their file listing, and recognized reference sections dropped by
 *   Readability are appended.
 * - Code. Code blocks are fenced and keep their language (read from
 *   `language-*`, `lang-*` or GitHub's `highlight-source-*` classes, recorded
 *   in a data attribute because Readability strips classes). A `<pre>` without
 *   a `<code>` child — how GitHub renders highlighted shell blocks — is treated
 *   as code too; previously its `# comment` lines became Markdown headings.
 *   A `<br>` inside a code block is a line break: Prism-rendered blocks
 *   (Docusaurus `span.token-line`, each ending in `<br>`) otherwise ran every
 *   line of code together on one line.
 * - Math. A KaTeX-rendered formula carries its own TeX source in a MathML
 *   `annotation[encoding="application/x-tex"]` next to its visual spans; the
 *   two ran together (often twice). Each `.katex` element with that annotation
 *   is replaced by its TeX source: a display formula (`.katex-display`) as a
 *   fenced `math` code block, an inline formula as inline code `$…$`, so the
 *   supplied text survives Markdown escaping verbatim. Nothing is rendered or
 *   reconstructed from visuals.
 * - Tables become GFM pipe tables instead of one cell per line. Tables pipes
 *   cannot express (nested tables, row spans) are kept as HTML rather than
 *   flattened or misaligned.
 * - Links with no visible text or image (heading permalink icons) are dropped
 *   rather than emitted as `[](#anchor)` noise.
 * - Card links (an anchor around block elements) keep their link on the first
 *   block instead of becoming unparseable multi-paragraph link text
 *   (block-links.ts).
 *
 * jsdom, Readability and Turndown are loaded only when a page is converted:
 * the web-ingest module is reachable from every CLI command, and jsdom alone
 * adds about 100 ms to start-up for commands that never touch the web.
 */

import type TurndownService from "turndown";
import { addBlockLinkRule } from "./block-links.js";
import { appendMissingReferenceSections, captureReferenceSections, extractHuggingFaceTreeListing } from "./web-site-rules.js";

/** Readable content extracted from an HTML page. */
export interface ReadableHtml {
  title: string;
  markdown: string;
}

/**
 * Largest column span honoured, the HTML specification's limit for `colspan`;
 * larger or malformed values cannot force huge rows.
 */
const MAX_COLSPAN = 1000;

/** Class-name patterns that declare a code block's language. */
const CODE_LANGUAGE_PATTERN = /(?:^|\s)(?:language|lang|highlight-source)-([A-Za-z0-9_+#.-]+)/;

/** Data attribute carrying a code block's language through Readability. */
const CODE_LANGUAGE_ATTRIBUTE = "data-code-language";

/**
 * Whether an element beside a heading is a recognized heading control, carrying
 * no content: MediaWiki's `[edit]` section link (`.mw-editsection`), or an
 * in-page permalink anchor (`href="#…"`) with no text and no media.
 */
function isRecognizedHeadingControl(element: Element): boolean {
  if (element.classList.contains("mw-editsection")) return true;
  const isPermalink = element.tagName === "A" && (element.getAttribute("href") ?? "").startsWith("#");
  return isPermalink && !(element.textContent ?? "").trim() && !element.querySelector("img, picture, svg image, video");
}

/**
 * Replace a div holding one heading plus recognized heading controls by the
 * heading. Only those controls are removed; a wrapper with direct text or any
 * other element (a paragraph, a citation link, an image) is left untouched.
 */
function unwrapHeadingWrappers(document: Document): void {
  for (const heading of Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
    const wrapper = heading.parentElement;
    if (wrapper?.tagName !== "DIV") continue;
    const hasDirectText = Array.from(wrapper.childNodes).some(
      (node) => node.nodeType === node.TEXT_NODE && (node.textContent ?? "").trim().length > 0,
    );
    const siblings = Array.from(wrapper.children).filter((child) => child !== heading);
    if (!hasDirectText && siblings.every(isRecognizedHeadingControl)) wrapper.replaceWith(heading);
  }
}

/** Record each code block's declared language on its `<pre>` so it survives Readability. */
function tagCodeLanguages(document: Document): void {
  for (const pre of Array.from(document.querySelectorAll("pre"))) {
    const classNames = [pre, pre.querySelector("code"), pre.parentElement].map((element) => element?.className ?? "");
    const language = classNames.join(" ").match(CODE_LANGUAGE_PATTERN)?.[1];
    if (language) pre.setAttribute(CODE_LANGUAGE_ATTRIBUTE, language);
  }
}

/** Replace each KaTeX formula by its own TeX annotation (see the file comment). */
function useMathSource(document: Document): void {
  for (const formula of Array.from(document.querySelectorAll(".katex"))) {
    const tex = formula.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
    if (!tex) continue;
    const display = formula.closest(".katex-display");
    if (display) {
      const pre = document.createElement("pre");
      pre.setAttribute(CODE_LANGUAGE_ATTRIBUTE, "math");
      pre.textContent = tex;
      display.replaceWith(pre);
    } else {
      const code = document.createElement("code");
      code.textContent = `$${tex}$`;
      formula.replaceWith(code);
    }
  }
}

/**
 * In-place DOM corrections applied before Readability: unwrap heading wrappers
 * that hold only recognized heading controls, flatten marked code lines
 * (flattenMarkedCodeLines), and record code languages.
 * Exported so the content-preservation invariant can be tested on the DOM
 * itself, independently of what Readability later keeps.
 */
export function prepareDocumentForReadability(document: Document): void {
  unwrapHeadingWrappers(document);
  useMathSource(document);
  flattenMarkedCodeLines(document);
  tagCodeLanguages(document);
}

/** Markdown fence for a code block, longer than any backtick run inside it. */
function fenceFor(code: string): string {
  const longestRun = Math.max(2, ...Array.from(code.matchAll(/`+/g), (match) => match[0].length));
  return "`".repeat(longestRun + 1);
}

/** Convert one table cell's HTML to single-line Markdown safe inside a pipe table. */
function cellMarkdown(service: TurndownService, cell: Element): string {
  return service.turndown(cell.innerHTML).replace(/\s*\n+\s*/g, " ").replace(/\|/g, "\\|").trim();
}

/** Column span of a cell (1 when absent or invalid). */
function colSpan(cell: Element): number {
  const span = Number.parseInt(cell.getAttribute("colspan") ?? "1", 10);
  return Number.isFinite(span) && span > 1 ? Math.min(span, MAX_COLSPAN) : 1;
}

/**
 * Whether a table can become a pipe table without misplacing values. Nested
 * tables and row-spanning cells cannot be expressed in GFM; such tables are
 * kept as HTML instead.
 */
function isPipeTableExpressible(table: Element): boolean {
  if (table.querySelector("table")) return false;
  return Array.from(table.querySelectorAll("td, th")).every(
    (cell) => Number.parseInt(cell.getAttribute("rowspan") ?? "1", 10) <= 1,
  );
}

/**
 * Render a table element as a GFM pipe table, its first row as the header. A
 * column-spanning cell keeps its value in its first column and leaves the
 * spanned columns empty. Tables that pipes cannot express stay HTML.
 */
function tableMarkdown(service: TurndownService, table: Element): string {
  if (!isPipeTableExpressible(table)) return `\n\n${table.outerHTML}\n\n`;
  // No nested tables remain here, so every descendant row belongs to this table.
  const rows = Array.from(table.querySelectorAll("tr")).map((row) =>
    Array.from(row.children).flatMap((cell) => {
      const spannedColumns = Array<string>(colSpan(cell) - 1).fill("");
      return [cellMarkdown(service, cell), ...spannedColumns];
    }),
  );
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (width === 0) return "";
  const line = (cells: string[]): string => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const [header, ...body] = rows;
  return `\n\n${[line(header), line(Array(width).fill("---")), ...body.map(line)].join("\n")}\n\n`;
}

/**
 * A code block's text with each `<br>` as a line break (textContent alone drops them); blank lines
 * and indentation are kept as served. Adapted from the historical retrieval converter's code handling.
 * A language label rendered inside the block (observed in the 2026-10-26 baseline:
 * `<pre><span class="label">bash</span><code class="language-bash">…</code></pre>`) is not code:
 * when the block has a `<code>` element, a direct child that neither is nor contains code and whose
 * whole text is the block's declared language is dropped. Blocks without `<code>`, containers of the
 * code (`pre > div > code`) and any other sibling text are kept.
 */
function codeBlockText(pre: Element): string {
  const copy = pre.cloneNode(true) as Element;
  removeLanguageLabels(copy, pre.getAttribute(CODE_LANGUAGE_ATTRIBUTE));
  for (const lineBreak of Array.from(copy.querySelectorAll("br"))) lineBreak.replaceWith("\n");
  return copy.textContent ?? "";
}

/** The attribute marking an element that renders one source line of a code block. */
const CODE_LINE_ATTRIBUTE = "data-geist-code-block-line";

/**
 * Code lines rendered as elements (observed in the 2026-10-26 baseline): each source
 * line is a `<div data-geist-code-block-line>` holding an aria-hidden line-number `<button>` and the
 * line's tokens, with no newline between lines, so every block was written as one run-together line;
 * Readability also turned blank-line divs into empty paragraphs and removed them. Before Readability,
 * each such marked line inside a `<pre>` is replaced by its text (without a direct aria-hidden
 * button child, the line number) ending in a line break when another marked line follows (a blank
 * line, rendered as a lone newline, is already ended). Only this marked wrapper is read as a line;
 * other code blocks are left exactly as served.
 */
function flattenMarkedCodeLines(document: Document): void {
  for (const line of Array.from(document.querySelectorAll(`pre [${CODE_LINE_ATTRIBUTE}]`))) {
    for (const child of Array.from(line.children)) {
      if (child.tagName === "BUTTON" && child.getAttribute("aria-hidden") === "true") child.remove();
    }
    const text = line.textContent ?? "";
    const next = line.nextElementSibling;
    const followed = Boolean(next && next.hasAttribute(CODE_LINE_ATTRIBUTE));
    line.replaceWith(document.createTextNode(followed && !text.endsWith("\n") ? `${text}\n` : text));
  }
}

/** Drop direct children (besides the code element) whose whole text is the declared language (see codeBlockText). */
function removeLanguageLabels(pre: Element, language: string | null): void {
  if (!language || !pre.querySelector("code")) return;
  for (const child of Array.from(pre.children)) {
    const holdsCode = child.tagName === "CODE" || Boolean(child.querySelector("code"));
    if (!holdsCode && (child.textContent ?? "").trim().toLowerCase() === language.toLowerCase()) child.remove();
  }
}

/** Add the code, table and empty-link rules to a Turndown service. */
function addFidelityRules(service: TurndownService): void {
  service.addRule("preformattedCode", {
    filter: (node) => node.nodeName === "PRE",
    replacement: (_content, node) => {
      const element = node as HTMLElement;
      const code = codeBlockText(element).replace(/\n$/, "");
      const fence = fenceFor(code);
      return `\n\n${fence}${element.getAttribute(CODE_LANGUAGE_ATTRIBUTE) ?? ""}\n${code}\n${fence}\n\n`;
    },
  });
  service.addRule("pipeTable", {
    filter: "table",
    replacement: (_content, node) => tableMarkdown(service, node as Element),
  });
  service.addRule("emptyLink", {
    filter: (node) => node.nodeName === "A" && !(node.textContent ?? "").trim() && !node.querySelector("img"),
    replacement: () => "",
  });
  addBlockLinkRule(service);
}

/**
 * Extract the readable content of an HTML page as Markdown.
 *
 * @param html - The page's markup.
 * @param baseUrl - The URL the page was finally served from; relative links
 *   and images resolve against it.
 * @returns The page title and its main content as Markdown.
 * @throws When Readability finds no readable content.
 */
export async function htmlToReadableMarkdown(html: string, baseUrl: string): Promise<ReadableHtml> {
  const [{ JSDOM }, { Readability }, { default: Turndown }] = await Promise.all([
    import("jsdom"),
    import("@mozilla/readability"),
    import("turndown"),
  ]);
  const { document } = new JSDOM(html, { url: baseUrl }).window;
  const listing = extractHuggingFaceTreeListing(document, baseUrl);
  if (listing) return listing;
  const referenceSections = captureReferenceSections(document, baseUrl);
  prepareDocumentForReadability(document);
  const article = new Readability(document).parse();
  if (!article || !article.content) {
    throw new Error(`Could not extract readable content from ${baseUrl}`);
  }
  const content = appendMissingReferenceSections(article.content, article.textContent ?? "", referenceSections, document);
  const service = new Turndown({ headingStyle: "atx", codeBlockStyle: "fenced" });
  addFidelityRules(service);
  return { title: article.title || "Untitled", markdown: service.turndown(content) };
}
