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

/** The first sentence: up to closing punctuation that ends the text or is followed by a space, or a full-width stop. */
const FIRST_SENTENCE = /^.*?(?:[.!?](?=\s|$)|[。！？])/u;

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

/** The first sentence of the first prose paragraph of a page body, as plain text; empty when it has no prose. */
export function openingSentence(body: string): string {
  const paragraphs = body.replace(FENCED_CODE, "").split(/\n\s*\n/);
  for (const paragraph of paragraphs) {
    const text = plainText(paragraph.split("\n").filter((line) => !NOT_PROSE.test(line)).join(" "));
    if (text) return capped(FIRST_SENTENCE.exec(text)?.[0] ?? text);
  }
  return "";
}
