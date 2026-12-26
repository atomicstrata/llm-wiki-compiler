/**
 * A page summary taken from the page itself.
 *
 * A page's summary normally comes from extraction. When a removed source's
 * pages are rebuilt from saved extractions, that text is not used, because it
 * may repeat what the removed source said. The opening sentence of the page
 * just written stands in for it, so the summary says nothing the page does not.
 */

/** Longest summary taken from a page, in characters. */
const MAX_SUMMARY_CHARS = 240;

/** A line that opens a heading, list, quote, table, comment, rule or fence rather than prose. */
const NOT_PROSE = /^\s*(?:#|[-*+]\s|\d+[.)]\s|>|\||<|```|~~~|---|\*\*\*)/;

/** Fenced code, whose lines could otherwise read as prose. */
const FENCED_CODE = /^\s*(```|~~~)[\s\S]*?^\s*\1[^\n]*$/gm;

/** Where a sentence may end: closing punctuation before a space and anything but a small letter, or a full-width stop. */
const SENTENCE_END = /[.!?](?=\s+[^\s\p{Ll}]|$)|[。！？]/gu;

/** Text that ends in initials ("U.S.", "e.g.") or a common abbreviation, whose full stop does not end a sentence. */
const ENDS_ABBREVIATED = /(?:^|[\s(])(?:(?:\p{L}\.)+|(?:dr|mr|mrs|ms|prof|st|no|vs|approx|inc|ltd|corp|fig)\.)$/iu;

/** Text without citation markers, link brackets and emphasis marks. */
function plainText(markdown: string): string {
  return markdown
    .replace(/\^\[[^\]]*\]/g, "")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*`]/g, "")
    .replace(/\s+/g, " ")
    .replace(/ (?=[.,;:!?])/g, "")
    .trim();
}

/** Shorten `text` to the limit at a word boundary. */
function capped(text: string): string {
  if (text.length <= MAX_SUMMARY_CHARS) return text;
  const cut = text.slice(0, MAX_SUMMARY_CHARS - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : cut.length)}…`;
}

/** The first sentence of `text`, or all of it when none ends. */
function firstSentence(text: string): string {
  for (const { index, 0: mark } of text.matchAll(SENTENCE_END)) {
    const sentence = text.slice(0, index + mark.length);
    if (!ENDS_ABBREVIATED.test(sentence)) return sentence;
  }
  return text;
}

/** The first sentence of the first prose paragraph of a page body, as plain text; empty when it has no prose. */
export function openingSentence(body: string): string {
  const paragraphs = body.replace(FENCED_CODE, "").split(/\n\s*\n/);
  for (const paragraph of paragraphs) {
    const text = plainText(paragraph.split("\n").filter((line) => !NOT_PROSE.test(line)).join(" "));
    if (text) return capped(firstSentence(text));
  }
  return "";
}
