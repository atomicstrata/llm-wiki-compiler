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
import { noteLeftOut, overLimit, promptLimit, PromptLimitError, requestBytes, utf8Bytes, utf8Start, type OversizedPrompt } from "../utils/prompt-limit.js";
import type { PageKindRule, SeedPage } from "../schema/index.js";
import { slugify } from "../utils/markdown.js";
import { dedicatedAnswerLine } from "./extraction-output.js";
import { withoutSummaries } from "./indexgen.js";
import { FRONTMATTER, formatSlices, LEAST_BODY_BYTES, numberSlice, sourceBlock, sourceTextOf, withoutLineNumbers, type SourceSlice } from "./prompt-budget.js";
import { activeConceptExtractionTool, buildExtractionPrompt, buildPagePrompt, buildSeedPagePrompt, type SourcePart } from "./prompts.js";
import { activeReExtractionTool, sectionReExtractionTool } from "./re-extraction.js";

/** One model request, as `callClaude` takes it. */
export type ModelRequest = Parameters<typeof callClaude>[0];

/** Ends a text that was cut to fit the limit. */
const CUT_MARKER = "\n[…cut to fit…]";

/** The most a cut gives up to end at a line's end. Less than {@link LEAST_BODY_BYTES}, so some text after the frontmatter always stays. */
const LINE_END_BYTES = 200;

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
  if (utf8Bytes(text) <= room) return text;
  const end = utf8Start(text, room - utf8Bytes(CUT_MARKER)).length;
  const lineEnd = text.lastIndexOf("\n", end);
  return text.slice(0, lineEnd > 0 && utf8Bytes(text.slice(lineEnd, end)) <= LINE_END_BYTES ? lineEnd : end) + CUT_MARKER;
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

/** The request that reads one source, or one section of it. */
function sourceRequest(source: string, index: string, previous: readonly string[], part?: SourcePart): ModelRequest {
  const reassess = part ? sectionReExtractionTool : activeReExtractionTool();
  const tool = previous.length ? reassess : activeConceptExtractionTool();
  return {
    purpose: "compile.extract-concepts",
    system: buildExtractionPrompt(source, index, previous, part, dedicatedAnswerLine(tool)),
    messages: [{ role: "user", content: "Extract the key concepts from this source." }],
    tools: [tool],
  };
}

/** Ends a list of page names that is not complete, so the model does not take it for all of them. */
const UNLISTED_PAGES = "(More pages exist but are not listed.)";

/** The names of the index's concept and saved-query pages without anything else. Typed pages have no such line and are left out. */
function pageNames(index: string): string {
  return withoutSummaries(index) || UNLISTED_PAGES;
}

/** The bytes the request that reads `source` takes in its smallest form: with the whole index, names only, or no names, and without titles of earlier sections. It fits exactly when this does. */
export function requiredSourceBytes(source: string, index: string, previous: readonly string[], part?: SourcePart): number {
  return smallestSourceBytes(source, index, previous, part && { ...part, found: [] });
}

/** The same with the titles of earlier sections that `part` holds. */
function smallestSourceBytes(source: string, index: string, previous: readonly string[], part?: SourcePart): number {
  const forms = [index, pageNames(index), UNLISTED_PAGES];
  return Math.min(...forms.map((shown) => requestBytes(sourceRequest(source, shown, previous, part))));
}

/**
 * The request that reads the source called `name`, or one section of it, within
 * the limit; the text of either is never cut. Titles of earlier sections go
 * last, after every page name.
 */
export function fitSourceRequest(name: string, source: string, index: string, previous: readonly string[], part?: SourcePart): ModelRequest {
  const request = sourceRequest(source, index, previous, part);
  if (!overLimit(request)) return request;
  if (part?.found.length && smallestSourceBytes(source, index, previous, part) > promptLimit()!) {
    noteLeftOut({ prompt: "source", name, part: "earlier-titles", bytes: utf8Bytes(part.found.join("\n")) });
    return fitSourceRequest(name, source, index, previous, { ...part, found: [] });
  }
  const names = pageNames(index);
  noteLeftOut({ prompt: "source", name, part: "index-summaries", bytes: utf8Bytes(index) - utf8Bytes(withoutSummaries(index)) });
  const titled = sourceRequest(source, names, previous, part);
  if (!overLimit(titled)) return titled;
  const limit = promptLimit()!;
  const required = requestBytes(sourceRequest(source, UNLISTED_PAGES, previous, part));
  if (required > limit) throw new PromptLimitError(limit, [{ prompt: "source", name, bytes: requiredSourceBytes(source, index, previous, part) }]);
  const lines = names.split("\n");
  const kept = leadingLines(lines, limit - required);
  noteLeftOut({ prompt: "source", name, part: "index-titles", bytes: utf8Bytes(lines.slice(kept.length).join("\n")) });
  return sourceRequest(source, [...kept, UNLISTED_PAGES].join("\n"), previous, part);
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
    const texts = sourceSlices.map(numberSlice);
    const bytes = leastBytes(texts, bytesWithoutSources({ slug, concept, sourceSlices, combinedContent: "", existingPage: "", relatedPages: [] }));
    return bytes > limit ? [{ prompt: "page" as const, name: slug, bytes, sources: new Set(sourceSlices.map(({ file }) => file)).size }] : [];
  });
  if (oversized.length > 0) throw new PromptLimitError(limit, oversized);
}

/** The page's source text cut to the room its other text leaves. Line numbers stay those of the source. */
function cutSources(parts: PagePromptParts): string {
  const slices = parts.sourceSlices ?? [];
  const required = bytesWithoutSources(parts);
  const numbered = slices.map(numberSlice);
  const cut = cutToShare(numbered, required, { prompt: "page", name: parts.slug });
  slices.forEach((slice, index) => noteLeftOut({
    prompt: "page", name: parts.slug, part: "source-text", from: slice.file,
    bytes: cut[index] === numbered[index] ? 0 : missingBytes(sourceTextOf(slice), withoutLineNumbers(cut[index]!)),
  }));
  return slices.map(({ file }, index) => sourceBlock(file, cut[index]!)).join("\n\n");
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
