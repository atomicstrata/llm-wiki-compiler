/**
 * Deterministic evidence matching for the benchmark.
 *
 * Matching is exact, whitespace-normalized and case-sensitive so a footnote
 * number such as "(3)" must be present for a footnote to count. Evidence is
 * judged on bytes together with location: a window or cited span counts only
 * when the matching text lies within the lines it shares with the expected
 * location. A wiki page that merely cites a file (or paraphrases a fact) does
 * not count as carrying the evidence. Verbatim text in a pack text field
 * (`wiki-text`) is a separate, weaker witness: text only, location unverified.
 */
import { extractClaimCitations } from "../../src/utils/markdown.js";
import type { BenchmarkCase, DeliveredContext, DeliveryVia, EvidenceLocation, EvidenceVariant, Stage } from "./types.js";

/** Corpus snapshot: full wiki page texts and source file texts keyed by `sources/` relative path. */
export interface Corpus {
  wikiPages: Array<{ path: string; content: string }>;
  sources: Map<string, string>;
}

export interface StageMeasurement {
  stage: Stage;
  via: DeliveryVia | null;
}

/** Collapse whitespace so line wrapping does not hide an otherwise exact match. */
function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Every acceptable form of a case's evidence (primary first). Empty for evidence-less cases. */
export function evidenceVariants(testCase: BenchmarkCase): EvidenceVariant[] {
  if (!testCase.evidence) return [];
  const { alternatives = [], ...primary } = testCase.evidence;
  return [primary, ...alternatives];
}

function rangesOverlap(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start <= b.end && b.start <= a.end;
}

function lineRangeText(source: string, start: number, end: number): string {
  return source.split("\n").slice(start - 1, end).join("\n");
}

/**
 * The lines both a delivered block (a source window or a cited span) and the
 * expected location cover, or null when they do not overlap. Evidence must be
 * found in this intersection: matching text elsewhere in a broader window is a
 * different line, not the gold span.
 */
function intersectionText(block: { start: number; end: number; text: string }, loc: EvidenceLocation): string | null {
  if (!rangesOverlap(block, loc)) return null;
  const start = Math.max(block.start, loc.start);
  const end = Math.min(block.end, loc.end);
  return lineRangeText(block.text, start - block.start + 1, end - block.start + 1);
}

function includesEvidence(haystack: string, evidence: string): boolean {
  return normalizeText(haystack).includes(normalizeText(evidence));
}

/**
 * Did compilation preserve the evidence? `present` when a page cites a line
 * range of the expected file whose source bytes contain it (`cited-span`,
 * preferred across all accepted variants), or else carries the exact text
 * (`wiki-text`, text only). `unknown` when neither is found and an expected
 * source file is missing from the corpus, so a citation could not be checked.
 */
export function measureCompile(corpus: Corpus, variants: EvidenceVariant[]): StageMeasurement {
  // Location-backed provenance across every accepted variant outranks a text-only match.
  if (variants.some((variant) => hasCitedSpan(corpus, variant))) return { stage: "present", via: "cited-span" };
  if (variants.some((variant) => corpus.wikiPages.some((page) => includesEvidence(page.content, variant.text)))) {
    return { stage: "present", via: "wiki-text" };
  }
  const unverifiable = variants.some((v) => v.locations.some((loc) => !corpus.sources.has(loc.file)));
  return { stage: unverifiable ? "unknown" : "absent", via: null };
}

function hasCitedSpan(corpus: Corpus, variant: EvidenceVariant): boolean {
  return corpus.wikiPages.some((page) =>
    extractClaimCitations(page.content).some((citation) =>
      citation.spans.some((span) => spanCoversEvidence(corpus, span, variant)),
    ),
  );
}

function spanCoversEvidence(
  corpus: Corpus,
  span: { file: string; lines?: { start: number; end: number } },
  variant: EvidenceVariant,
): boolean {
  if (!span.lines) return false;
  const source = corpus.sources.get(span.file);
  if (source === undefined) return false;
  const cited = { ...span.lines, text: lineRangeText(source, span.lines.start, span.lines.end) };
  return variant.locations.some((loc) => loc.file === span.file && matchesWithin(cited, loc, variant.text));
}

/** Did the exact evidence reach the final (post-budget) context? */
export function measureDelivery(context: DeliveredContext, variants: EvidenceVariant[]): StageMeasurement {
  // A source window verified for any accepted variant outranks a text-only match for another.
  if (variants.some((variant) => context.windows.some((window) => windowMatches(window, variant)))) {
    return { stage: "present", via: "source-window" };
  }
  if (variants.some((variant) => context.texts.some((text) => includesEvidence(text, variant.text)))) {
    return { stage: "present", via: "wiki-text" };
  }
  return { stage: "absent", via: null };
}

function windowMatches(window: DeliveredContext["windows"][number], variant: EvidenceVariant): boolean {
  return variant.locations.some((loc) => loc.file === window.file && matchesWithin(window, loc, variant.text));
}

function matchesWithin(block: { start: number; end: number; text: string }, loc: EvidenceLocation, evidence: string): boolean {
  const overlap = intersectionText(block, loc);
  return overlap !== null && includesEvidence(overlap, evidence);
}
