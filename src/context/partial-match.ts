/**
 * @file src/context/partial-match.ts
 * @description Last-resort partial matching for `llmwiki context`.
 *
 * The strict viewer search (`searchPages`) needs every whitespace token of the
 * prompt on one page, so a plain question ("What was the median wage for
 * software developers?") matches nothing: its stop words and trailing "?" are
 * tokens too. When strict search, exact slug/title and semantic retrieval all
 * found no page, the ranker calls {@link findPartialMatches} instead of
 * returning an empty pack.
 *
 * The procedure is deterministic and model-free:
 *   1. Reduce the prompt to content terms: lowercase, strip surrounding
 *      punctuation, drop common English function words and one-letter tokens,
 *      de-duplicate, cap the count.
 *   2. Weight each term by how rare it is across the snapshot's pages
 *      (`ln(1 + pages / pagesContainingTerm)`); a term found on no page counts
 *      double a one-page term, so an uncovered topic lowers every page's
 *      coverage instead of being ignored.
 *   3. A page's coverage is the weighted share of the prompt's terms it holds,
 *      plus a bonus (for ordering only) for terms in the title.
 *   4. A page is returned only when it holds at least two distinct terms (one
 *      if the prompt has one) and its coverage reaches {@link COVERAGE_FLOOR}.
 *      So a page that merely shares a common word with an unrelated question
 *      is not presented as evidence.
 *
 * No stemming library: terms of four or more characters match as substrings,
 * like the strict search (so "grow" finds "growth"); shorter terms must match
 * a whole word so "ai" does not match "said". A prompt in a language without
 * spaces is split on whitespace only, so it is not segmented into words; no
 * behavior is promised for such languages. An all-function-word prompt yields
 * no terms and returns no pages.
 */

import type { ViewerPage, ViewerSnapshot } from "../viewer/types.js";

/** Most distinct content terms considered; bounds work for a pasted paragraph. */
const MAX_TERMS = 24;
/** Longest prompt prefix read, in characters. */
const MAX_PROMPT_CHARS = 2000;
/** Terms shorter than this must match a whole word. */
const SUBSTRING_MIN_LENGTH = 4;
/**
 * A term found on no page is the likeliest topic of an uncovered question, so
 * it counts this many times a one-page term against every page's coverage.
 * Development heuristic: 2 and {@link COVERAGE_FLOOR} were picked on one
 * corpus by sweeping 1-3 and 0.3-0.5; they trade recall against unrelated
 * pages and are not validated optima.
 */
const ABSENT_TERM_FACTOR = 2;
/** Weighted share of the prompt's terms a page must hold to be returned (development heuristic, see above). */
const COVERAGE_FLOOR = 0.4;
/** Saturation constant of the occurrence count: a term seen K times earns half its weight. */
const OCCURRENCE_HALF_SATURATION = 2;
/** Occurrences counted per term and page; bounds work on very long pages. */
const MAX_COUNTED_OCCURRENCES = 20;
/** Ordering bonus for terms found in the page title, as a share of their weight (not used for the floor). */
const TITLE_BONUS = 0.5;
const SNIPPET_RADIUS = 60;

const FUNCTION_WORDS = new Set(
  (
    "a about above after again against all also am an and any are aren't as at be because been before being " +
    "below between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down " +
    "during each few for from further get gets had hadn't has hasn't have haven't having he her here hers him " +
    "his how i if in into is isn't it its just like me more most much my no nor not of off on once only or " +
    "other our ours out over own same she should shouldn't so some such than that the their theirs them then " +
    "there these they this those through to too under until up us very was wasn't we were weren't what when " +
    "where which while who whom whose why will with won't would wouldn't you your yours " +
    "tell please give show many what's that's it's there's here's who's let's he's she's i'm you're we're they're i've you've we've they've i'll you'll we'll they'll " +
    // Only function words. Words such as "page", "table", "document" or "listed" can be topics,
    // so they stay searchable even though fewer ignored words lower recall on the BLS questions.
    "may might must shall"
  ).split(" "),
);

/** One page that partly matched the prompt. */
export interface PartialMatch {
  page: ViewerPage;
  /** Relevance for ordering and scoring, in (0, 1]: saturating term frequency plus a title bonus. */
  coverage: number;
  /** True when at least one term appears in the page title. */
  inTitle: boolean;
  /** Body text around the earliest matched term, for `primary[].summary`. */
  snippet: string;
}

/**
 * One folding for prompt terms and page text, so an accented word stored in
 * decomposed form still matches and curly apostrophes match straight ones
 * ("what’s" is the function word "what's").
 */
function fold(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'");
}

/** Content terms of a prompt: lowercase, punctuation-trimmed, function words removed, de-duplicated. */
export function contentTerms(prompt: string): string[] {
  if (typeof prompt !== "string") return [];
  const words = fold(prompt.slice(0, MAX_PROMPT_CHARS)).split(/\s+/);
  const terms = new Set<string>();
  for (const word of words) {
    // Keep a trailing + or # so "c++" and "c#" are not reduced to the letter "c".
    // A possessive ("president's") names the same term as the bare word.
    const term = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+#]+$/gu, "").replace(/'s$/, "");
    if (term.length < 2 || FUNCTION_WORDS.has(term)) continue;
    terms.add(term);
    if (terms.size >= MAX_TERMS) break;
  }
  return [...terms];
}

/**
 * Index of the first match of `term` in `haystack` (already folded) at or after `from`, or -1.
 * The ONE matcher: qualification, occurrence counts and the snippet position all use it, so
 * they cannot disagree. Terms of {@link SUBSTRING_MIN_LENGTH}+ characters match as substrings;
 * shorter ones only as whole words.
 */
function findTerm(haystack: string, term: string, from = 0): number {
  if (term.length >= SUBSTRING_MIN_LENGTH) return haystack.indexOf(term, from);
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "gu");
  pattern.lastIndex = from;
  return pattern.exec(haystack)?.index ?? -1;
}

/** Does `haystack` contain `term` under {@link findTerm}'s rule? */
function holdsTerm(haystack: string, term: string): boolean {
  return findTerm(haystack, term) >= 0;
}

interface PageText {
  page: ViewerPage;
  titleLower: string;
  bodyLower: string;
}

/** Rank pages that hold some, but not all, of the prompt's content terms. Empty when none qualify. */
export function findPartialMatches(snapshot: ViewerSnapshot, prompt: string): PartialMatch[] {
  const terms = contentTerms(prompt);
  const pageCount = snapshot.pages.length;
  if (terms.length === 0 || pageCount === 0) return [];
  const texts: PageText[] = snapshot.pages.map((page) => ({
    page,
    titleLower: fold(page.title),
    bodyLower: fold(page.body),
  }));
  const holders = terms.map((term) => texts.filter((t) => holdsTerm(t.titleLower, term) || holdsTerm(t.bodyLower, term)).length);
  const weights = holders.map((df) => Math.log(1 + pageCount / Math.max(1, df)) * (df === 0 ? ABSENT_TERM_FACTOR : 1));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const matches: PartialMatch[] = [];
  for (const text of texts) {
    const match = scorePage(text, { terms, weights, totalWeight });
    if (match) matches.push(match);
  }
  return matches;
}

interface TermStats {
  terms: string[];
  weights: number[];
  totalWeight: number;
}

/** Score one page, or return null when it misses the distinct-term or coverage floor. */
function scorePage(text: PageText, stats: TermStats): PartialMatch | null {
  const matched: number[] = [];
  let inTitle = false;
  let weight = 0;
  let titleWeight = 0;
  let frequencyWeight = 0;
  stats.terms.forEach((term, i) => {
    const inTitleHere = holdsTerm(text.titleLower, term);
    if (!inTitleHere && !holdsTerm(text.bodyLower, term)) return;
    matched.push(i);
    inTitle ||= inTitleHere;
    weight += stats.weights[i];
    frequencyWeight += stats.weights[i] * saturate(countOccurrences(text.bodyLower, term));
    if (inTitleHere) titleWeight += stats.weights[i];
  });
  if (matched.length < Math.min(2, stats.terms.length)) return null;
  // The floor uses plain coverage so a title hit cannot lift an unrelated page over it; the
  // relevance below only orders pages that already qualified.
  const plainCoverage = weight / stats.totalWeight;
  if (plainCoverage < COVERAGE_FLOOR) return null;
  const coverage = Math.min(1, (frequencyWeight + titleWeight * TITLE_BONUS) / stats.totalWeight);
  return { page: text.page, coverage, inTitle, snippet: snippetAround(text, stats.terms, matched) };
}

/** Occurrences of `term` in `haystack`, capped, counted with {@link findTerm}. */
function countOccurrences(haystack: string, term: string): number {
  let count = 0;
  let from = findTerm(haystack, term);
  while (from >= 0 && count < MAX_COUNTED_OCCURRENCES) {
    count += 1;
    from = findTerm(haystack, term, from + term.length);
  }
  return count;
}

/** Map an occurrence count into [0, 1): one hit earns a third, many hits approach 1. */
function saturate(count: number): number {
  return count / (count + OCCURRENCE_HALF_SATURATION);
}

/** Body text within ±{@link SNIPPET_RADIUS} characters of the earliest matched term; the title when none is in the body. */
function snippetAround(text: PageText, terms: string[], matched: number[]): string {
  const positions = matched.map((i) => findTerm(text.bodyLower, terms[i])).filter((p) => p >= 0);
  if (positions.length === 0) return text.page.title;
  // Offsets come from the folded text; slice the folded-but-not-lowercased body so they line up.
  const normalized = text.page.body.normalize("NFKC");
  const source = normalized.length === text.bodyLower.length ? normalized : text.bodyLower;
  const at = Math.min(...positions);
  const start = Math.max(0, at - SNIPPET_RADIUS);
  const end = Math.min(source.length, at + SNIPPET_RADIUS);
  const flat = source.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${flat}${end < source.length ? "…" : ""}`;
}
