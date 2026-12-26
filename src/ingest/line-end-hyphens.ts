/**
 * @file src/ingest/line-end-hyphens.ts
 * @description Puts back together words that a page layout split across two lines.
 *
 * PDF text keeps the printed line ends, so "inter-" and "national" are saved as
 * two words that search and quoting cannot find. The rest of the word moves up to
 * the line it began on. A hyphen at a line end can also be part of the word
 * ("well-" / "known"), so the rest of the document decides. When it does not
 * settle the matter and both halves are words of their own there, the hyphen
 * stays: a kept hyphen loses nothing, a wrong join makes a new word. Anything that is not plainly one split word,
 * such as names, numbers, addresses and shared endings ("short-" / "and"), is
 * left exactly as it was.
 */

const SOFT_HYPHEN = "\u00ad";

/** A line's last word when it ends in a hyphen: at least two letters, with only opening punctuation before it. */
const SPLIT_START = /(?:^|\s)[("'“‘«[]*(\p{L}{2,})[-\u00ad]$/u;
/** The next line's first word: lowercase letters, then an ending such as "’s" and any closing punctuation, up to a space or the line's end. */
const SPLIT_END = /^(\p{Ll}\p{L}*)((?:['’]\p{L}{1,2})?[^\s\p{L}\p{N}-]*)(?:\s+|$)/u;
/** Both halves of a word at a line end, which say nothing about how the document writes that word. */
const SPLIT_HALVES = /\p{L}+[-\u00ad]\n\s*\p{L}+/gu;
/** A whole word, with the hyphens inside it. */
const WORD = /(?<![\p{L}\p{N}-])\p{L}+(?:-\p{L}+)*(?![\p{L}\p{N}-])/gu;
/** Shorter first halves ("be-cause", "in-stead") are far more often a split than a word of their own. */
const MIN_COMPOUND_START = 3;
/** First halves that are always written with their hyphen. */
const HYPHENATING_PREFIXES = new Set(["self"]);
/** Words that follow a hyphen when two words share an ending, as in "short- and long-term". */
const SHARED_ENDING_WORDS = new Set(["and", "or", "nor", "to", "than", "vs", "versus", "und", "oder", "bis", "et", "ou", "y", "o", "e"]);

/** Whether the hyphen between `start` and `end` belongs to the word, judged by the document's other `words`. */
function isHyphenKept(start: string, end: string, words: ReadonlySet<string>): boolean {
  if (words.has(`${start}-${end}`)) return true;
  if (words.has(start + end)) return false;
  return HYPHENATING_PREFIXES.has(start) || (start.length >= MIN_COMPOUND_START && words.has(start) && words.has(end));
}

/** Every whole word of `text` in lower case. */
function wholeWords(text: string): Set<string> {
  return new Set([...text.replace(SPLIT_HALVES, " ").matchAll(WORD)].map(([word]) => word.toLowerCase()));
}

/** Join `line` with the word that continues it at the start of `next`; null when they are not one split word. */
function joinSplit(line: string, next: string, words: ReadonlySet<string>): [line: string, rest: string] | null {
  const start = SPLIT_START.exec(line)?.[1];
  const end = SPLIT_END.exec(next);
  if (start === undefined || end === null) return null;
  const isSoft = line.endsWith(SOFT_HYPHEN);
  if (!isSoft && SHARED_ENDING_WORDS.has(end[1]!) && !words.has(`${start}${end[1]!}`.toLowerCase())) return null;
  const keepsHyphen = !isSoft && isHyphenKept(start.toLowerCase(), end[1]!.toLowerCase(), words);
  return [`${keepsHyphen ? line : line.slice(0, -1)}${end[1]!}${end[2]!}`, next.slice(end[0].length)];
}

/**
 * Rejoin the words that `text` splits with a hyphen at a line end.
 * @param text - Extracted text with its printed line ends.
 * @returns The text with each split word whole on the line where it began.
 */
export function joinLineEndHyphens(text: string): string {
  const words = wholeWords(text);
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    const joined = lines.length === 0 ? null : joinSplit(lines.at(-1)!, line, words);
    if (joined === null) { lines.push(line); continue; }
    lines[lines.length - 1] = joined[0];
    if (joined[1] !== "") lines.push(joined[1]);
  }
  return lines.join("\n");
}
