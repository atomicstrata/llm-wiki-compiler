/**
 * @file src/compiler/prompt-fit.ts
 * @description Builds a compile's model requests and makes each fit the run's
 * limit (`utils/prompt-limit.ts`). Without a limit every request is built from
 * all of its text, exactly as it always was.
 *
 * What is left out, least costly first:
 *  - reading a source: the index's summaries, then its titles. Never the
 *    source's own text, because no page could then find what was cut;
 *  - writing a page: the related pages, the link targets, the existing page,
 *    and only then source text;
 *  - writing a seed page: the text of its related pages, its only material.
 *
 * Texts that must share the room are cut fairly: a short one stays whole and
 * the rest get equal shares, whatever their order.
 */

import type { callClaude } from "../utils/llm.js";
import { noteLeftOut, overLimit, promptLimit, PromptLimitError, requestBytes, utf8Bytes, type OversizedPrompt } from "../utils/prompt-limit.js";
import type { PageKindRule, SeedPage } from "../schema/index.js";
import { slugify } from "../utils/markdown.js";
import { withoutSummaries } from "./indexgen.js";
import { formatSlices, numberLines, sourceBlock, sourceTextOf, type SourceSlice } from "./prompt-budget.js";
import { activeConceptExtractionTool, buildExtractionPrompt, buildPagePrompt, buildSeedPagePrompt } from "./prompts.js";
import { activeReExtractionTool } from "./re-extraction.js";

/** One model request, as `callClaude` takes it. */
export type ModelRequest = Parameters<typeof callClaude>[0];

/** Ends a text that was cut to fit the limit. */
const CUT_MARKER = "\n[…cut to fit…]";

/**
 * The least room after its frontmatter for each text that shares a request,
 * line numbers and marker included; a shorter one takes only its size. A
 * request with less is refused, so a page never lists a source of which
 * nothing but the frontmatter was sent.
 */
const LEAST_BODY_BYTES = 500;

/** The most a cut gives up to end at a line's end. Less than {@link LEAST_BODY_BYTES}, so some text after the frontmatter always stays. */
const LINE_END_BYTES = 200;

/** Frontmatter at the start of a text, with or without line numbers. */
const FRONTMATTER = /^(?: *\d+ \| )?---\r?\n[^]*?\n(?: *\d+ \| )?---(?=\r?\n|$)/;

/** Between two whole pages in one prompt. */
const PAGE_SEPARATOR = "\n\n---\n\n";

/** A page given to the model as context. */
export interface ContextPage {
  slug: string;
  content: string;
}

/** Everything a concept page's request is built from. */
export interface PagePromptParts {
  slug: string;
  concept: string;
  /** The page's source text as it is sent when nothing is cut. */
  combinedContent: string;
  /** The same text by source; needed only to cut it. */
  sourceSlices?: readonly SourceSlice[];
  existingPage: string;
  relatedPages: readonly ContextPage[];
  linkTargets?: readonly string[];
}

/**
 * The size each text may have when texts of `sizes` share `room`: a text under
 * the equal share stays whole and gives the rest of its share to the others.
 */
export function fairShares(sizes: readonly number[], room: number): number[] {
  const shares = new Array<number>(sizes.length);
  const ascending = sizes.map((size, index) => ({ size, index })).sort((a, b) => a.size - b.size || a.index - b.index);
  let left = Math.max(0, room);
  ascending.forEach(({ size, index }, position) => {
    shares[index] = Math.min(size, Math.floor(left / (ascending.length - position)));
    left -= shares[index];
  });
  return shares;
}

/**
 * The start of `text` in at most `room` bytes, marker included. It ends at a
 * line's end if there is one in its last {@link LINE_END_BYTES}.
 */
export function cutText(text: string, room: number): string {
  const bytes = Buffer.from(text, "utf-8");
  if (bytes.length <= room) return text;
  let end = room - utf8Bytes(CUT_MARKER);
  // A byte of the form 10xxxxxx continues a character, so the cut moves back to that character's start.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  const lineEnd = bytes.lastIndexOf("\n", end);
  return bytes.toString("utf-8", 0, lineEnd > 0 && end - lineEnd <= LINE_END_BYTES ? lineEnd : end) + CUT_MARKER;
}

/** The least room `text` needs in a request it shares. */
function leastRoom(text: string): number {
  return Math.min(utf8Bytes(text), utf8Bytes(FRONTMATTER.exec(text)?.[0] ?? "") + LEAST_BODY_BYTES);
}

/** The smallest request that has room for a part of each of `texts` next to its `required` bytes. */
function leastBytes(texts: readonly string[], required: number): number {
  return texts.reduce((sum, text) => sum + leastRoom(text), required);
}

/** `texts` cut to share what the limit leaves after the request's `required` bytes, or a refusal that says what would do. */
function cutToShare(texts: readonly string[], required: number, refused: Omit<OversizedPrompt, "bytes">): string[] {
  const least = leastBytes(texts, required);
  const limit = promptLimit()!;
  if (least > limit || texts.length === 0) throw new PromptLimitError(limit, [{ ...refused, bytes: least }]);
  const shares = fairShares(texts.map((text) => utf8Bytes(text) - leastRoom(text)), limit - least);
  return texts.map((text, index) => cutText(text, leastRoom(text) + shares[index]!));
}

/** How much of `text` is missing from `shown`, its start as {@link cutText} left it. */
function missingBytes(text: string, shown: string): number {
  return text === shown ? 0 : Math.max(0, utf8Bytes(text) - utf8Bytes(shown.slice(0, -CUT_MARKER.length)));
}

/** The request that reads one source. */
function sourceRequest(source: string, index: string, previous: readonly string[]): ModelRequest {
  return {
    purpose: "compile.extract-concepts",
    system: buildExtractionPrompt(source, index, previous),
    messages: [{ role: "user", content: "Extract the key concepts from this source." }],
    tools: [previous.length ? activeReExtractionTool() : activeConceptExtractionTool()],
  };
}

/** Ends a list of page names that is not complete, so the model does not take it for all of them. */
const UNLISTED_PAGES = "(More pages exist but are not listed.)";

/** The names of the index's concept and saved-query pages without anything else. Typed pages have no such line and are left out. */
function pageNames(index: string): string {
  return withoutSummaries(index) || UNLISTED_PAGES;
}

/** The bytes the request that reads `source` takes in its smallest form: with the whole index, names only, or no names. It fits exactly when this does. */
export function requiredSourceBytes(source: string, index: string, previous: readonly string[]): number {
  const forms = [index, pageNames(index), UNLISTED_PAGES];
  return Math.min(...forms.map((shown) => requestBytes(sourceRequest(source, shown, previous))));
}

/** The request that reads the source called `name`, within the limit; its text is never cut. */
export function fitSourceRequest(name: string, source: string, index: string, previous: readonly string[]): ModelRequest {
  const request = sourceRequest(source, index, previous);
  if (!overLimit(request)) return request;
  const names = pageNames(index);
  noteLeftOut({ prompt: "source", name, part: "index-summaries", bytes: utf8Bytes(index) - utf8Bytes(withoutSummaries(index)) });
  const titled = sourceRequest(source, names, previous);
  if (!overLimit(titled)) return titled;
  const limit = promptLimit()!;
  const required = requestBytes(sourceRequest(source, UNLISTED_PAGES, previous));
  if (required > limit) throw new PromptLimitError(limit, [{ prompt: "source", name, bytes: requiredSourceBytes(source, index, previous) }]);
  const lines = names.split("\n");
  const kept = leadingLines(lines, limit - required);
  noteLeftOut({ prompt: "source", name, part: "index-titles", bytes: utf8Bytes(lines.slice(kept.length).join("\n")) });
  return sourceRequest(source, [...kept, UNLISTED_PAGES].join("\n"), previous);
}

/** As many of the first `lines` as fit in `room`, each with its line break. */
function leadingLines(lines: readonly string[], room: number): readonly string[] {
  let used = 0;
  const end = lines.findIndex((line) => (used += utf8Bytes(line) + 1) > room);
  return end === -1 ? lines : lines.slice(0, end);
}

/** The sources, of those about to be read, whose request cannot fit; empty without a limit. */
export function oversizedSources(sources: readonly { name: string; bytes: number }[]): OversizedPrompt[] {
  const limit = promptLimit();
  return limit === undefined ? [] : sources.filter(({ bytes }) => bytes > limit).map((source) => ({ prompt: "source", ...source }));
}

/** The request that writes one concept page. */
function pageRequest(parts: PagePromptParts): ModelRequest {
  const related = parts.relatedPages.map(({ content }) => content).join(PAGE_SEPARATOR);
  return {
    purpose: "compile.generate-page",
    system: buildPagePrompt(parts.concept, parts.combinedContent, parts.existingPage, related, parts.linkTargets),
    messages: [{ role: "user", content: `Write the wiki page for "${parts.concept}".` }],
  };
}

/** The request that writes one concept page, within the limit, and the source text it shows. */
export function fitPageRequest(parts: PagePromptParts): { request: ModelRequest; combinedContent: string } {
  if (promptLimit() === undefined) return { request: pageRequest(parts), combinedContent: parts.combinedContent };
  let fitted = parts;
  const over = (): boolean => overLimit(pageRequest(fitted));
  const page = { prompt: "page", name: parts.slug } as const;
  while (fitted.relatedPages.length > 0 && over()) {
    const last = fitted.relatedPages.at(-1)!;
    noteLeftOut({ ...page, part: "related-page", from: last.slug, bytes: utf8Bytes(last.content) });
    fitted = { ...fitted, relatedPages: fitted.relatedPages.slice(0, -1) };
  }
  if (fitted.linkTargets?.length && over()) {
    noteLeftOut({ ...page, part: "link-targets", bytes: utf8Bytes(fitted.linkTargets.join("\n")) });
    fitted = { ...fitted, linkTargets: [] };
  }
  if (fitted.existingPage && over()) {
    noteLeftOut({ ...page, part: "existing-page", bytes: utf8Bytes(fitted.existingPage) });
    fitted = { ...fitted, existingPage: "" };
  }
  if (over()) fitted = { ...fitted, combinedContent: cutSources(fitted) };
  return { request: pageRequest(fitted), combinedContent: fitted.combinedContent };
}

/** The bytes a page's request takes besides its sources' text. */
function bytesWithoutSources(parts: PagePromptParts): number {
  const headings = (parts.sourceSlices ?? []).map(({ file }) => sourceBlock(file, "")).join("\n\n");
  return requestBytes(pageRequest({ ...parts, combinedContent: headings }));
}

/**
 * Refuse, before the first page is written, when the request of any of `pages`
 * cannot fit, naming all of them. A page refused later would leave others
 * already paid for, and proposals already staged that hide it from a retry.
 */
export function requirePagesFit(pages: readonly Pick<PagePromptParts, "slug" | "concept" | "sourceSlices">[]): void {
  const limit = promptLimit();
  if (limit === undefined) return;
  const oversized = pages.flatMap(({ slug, concept, sourceSlices = [] }) => {
    const texts = sourceSlices.map(({ content }) => numberLines(content));
    const bytes = leastBytes(texts, bytesWithoutSources({ slug, concept, sourceSlices, combinedContent: "", existingPage: "", relatedPages: [] }));
    return bytes > limit ? [{ prompt: "page" as const, name: slug, bytes, sources: new Set(sourceSlices.map(({ file }) => file)).size }] : [];
  });
  if (oversized.length > 0) throw new PromptLimitError(limit, oversized);
}

/** The page's source text cut to the room its other text leaves. Line numbers stay those of the source. */
function cutSources(parts: PagePromptParts): string {
  const slices = parts.sourceSlices ?? [];
  const required = bytesWithoutSources(parts);
  const cut = cutToShare(slices.map(({ content }) => numberLines(content)), required, { prompt: "page", name: parts.slug });
  slices.forEach((slice, index) => noteLeftOut({
    prompt: "page", name: parts.slug, part: "source-text", from: slice.file,
    bytes: missingBytes(sourceTextOf(slice), withoutLineNumbers(cut[index]!)),
  }));
  return slices.map(({ file }, index) => sourceBlock(file, cut[index]!)).join("\n\n");
}

/** Numbered text as it is in its source. */
function withoutLineNumbers(numbered: string): string {
  return numbered.replace(/^ *\d+ \| /gm, "");
}

/** The request that writes one seed page, within the limit. */
export function fitSeedPageRequest(seed: SeedPage, rule: PageKindRule, related: readonly ContextPage[]): ModelRequest {
  const build = (contents: readonly string[]): ModelRequest => ({
    purpose: "compile.generate-seed-page",
    system: buildSeedPagePrompt(seed, rule, contents.join(PAGE_SEPARATOR)),
    messages: [{ role: "user", content: `Write the ${seed.kind} page titled "${seed.title}".` }],
  });
  const contents = related.map(({ content }) => content);
  const whole = build(contents);
  if (!overLimit(whole)) return whole;
  const name = slugify(seed.title);
  const cut = cutToShare(contents, requestBytes(build(contents.map(() => ""))), { prompt: "seed-page", name });
  related.forEach(({ slug, content }, index) => noteLeftOut({ prompt: "seed-page", name, part: "related-page", from: slug, bytes: missingBytes(content, cut[index]!) }));
  return build(cut);
}
