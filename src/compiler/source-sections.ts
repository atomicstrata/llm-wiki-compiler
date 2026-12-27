/**
 * @file src/compiler/source-sections.ts
 * @description Splits a long source into sections that are read one request
 * each (`sectionBytes`), and shows a page writer only the sections it needs.
 *
 * The number of requests that read a source follows from its text and the
 * option alone: sections cover the text exactly, in order, and every section
 * but the last fills more than half of the size.
 *
 * What a concept was found in is kept as offsets into the source text
 * ({@link TextSpan}), not as line numbers, because one long line can hold
 * several sections. Line numbers are worked out when the text is shown, so a
 * citation always names a line of the source itself.
 *
 * The option lives in `AsyncLocalStorage`, like a run's other settings
 * (`prompt-limit.ts`), so overlapping compiles stay apart.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { utf8Bytes, utf8Start } from "../utils/prompt-limit.js";
import type { TextSpan } from "../utils/types.js";

/** The smallest `sectionBytes`: below this a section says too little to name a concept. */
const MIN_SECTION_BYTES = 1_000;

/** Where a section may start, best first: a Markdown heading, the text after a blank line, a line, a word. */
const BREAKS = [/\n(?=#{1,6} )/g, /\n[ \t\r]*\n/g, /\n/g, /[ \t]/g];

const sectionScope = new AsyncLocalStorage<number | undefined>();

/** What {@link assertSectionOptions} checks of a compile's options. */
interface SectionOptions {
  readonly sectionBytes?: number;
  readonly maxConceptsPerSource?: number;
}

/**
 * Refuse a size that is not a whole number of at least {@link MIN_SECTION_BYTES}.
 * A ceiling per source is refused with it: the first sections would use it up,
 * and the rest of a long document would be lost without a trace.
 */
export function assertSectionOptions({ sectionBytes, maxConceptsPerSource }: SectionOptions): void {
  if (sectionBytes === undefined) return;
  if (!Number.isSafeInteger(sectionBytes) || sectionBytes < MIN_SECTION_BYTES) {
    throw new Error(`sectionBytes must be a whole number of at least ${MIN_SECTION_BYTES}`);
  }
  if (maxConceptsPerSource !== undefined) throw new Error("sectionBytes cannot be combined with maxConceptsPerSource");
}

/** Run one compile that reads sources longer than `sectionBytes` in sections; `undefined` reads every source whole. */
export function withSections<T>(sectionBytes: number | undefined, run: () => T): T {
  return sectionScope.run(sectionBytes, run);
}

/** The running compile's sections of `text`: one that is all of it, unless the option is set and the text is longer. */
export function sectionsOf(text: string): TextSpan[] {
  const size = sectionScope.getStore();
  return size === undefined ? [{ start: 0, end: text.length }] : splitText(text, size);
}

/** `text` in sections of at most `size` UTF-8 bytes. */
export function splitText(text: string, size: number): TextSpan[] {
  const sections: TextSpan[] = [];
  let start = 0;
  while (true) {
    // A character takes at least one byte, so no more than `size` of them can fit.
    const window = utf8Start(text.slice(start, start + size), size);
    if (start + window.length >= text.length) return [...sections, { start, end: text.length }];
    const end = start + sectionLength(window, utf8Start(window, size / 2).length);
    sections.push({ start, end });
    start = end;
  }
}

/** How much of `window` its section takes: up to the last of the best breaks after `least`, or all of it. */
function sectionLength(window: string, least: number): number {
  for (const pattern of BREAKS) {
    const ends = [...window.matchAll(pattern)].map((match) => match.index + match[0].length);
    const last = ends.at(-1);
    if (last !== undefined && last > least) return last;
  }
  return window.length;
}

/** `spans` in order, with those that overlap or touch joined. */
export function joinSpans(spans: readonly TextSpan[]): TextSpan[] {
  const joined: TextSpan[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const last = joined.at(-1);
    if (last && span.start <= last.end) joined[joined.length - 1] = { start: last.start, end: Math.max(last.end, span.end) };
    else joined.push(span);
  }
  return joined;
}

/** Whether saved `spans` can be shown from `text`: in order, inside it, and not through a character. */
export function spansFit(text: string, spans: readonly TextSpan[]): boolean {
  let from = 0;
  return spans.length > 0 && spans.every(({ start, end }) => {
    const fits = start >= from && start < end && end <= text.length && !splitsCharacter(text, start) && !splitsCharacter(text, end);
    from = end;
    return fits;
  });
}

/** Whether `offset` falls between the two halves of one character. */
function splitsCharacter(text: string, offset: number): boolean {
  return /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(Math.max(0, offset - 1), offset + 1));
}
