/**
 * Deterministic evidence matching for the benchmark.
 *
 * Matching is exact, whitespace-normalized and case-sensitive so a footnote
 * number such as "(3)" must be present for a footnote to count. Evidence is
 * judged on bytes together with location: a window counts only when the cited
 * file, an overlapping line range and the matching text all agree, and a
 * wiki page that merely cites a file (or paraphrases a fact) does not count as
 * carrying the evidence.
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

function includesEvidence(haystack: string, evidence: string): boolean {
  return normalizeText(haystack).includes(normalizeText(evidence));
}

/**
 * Did compilation preserve the evidence? `present` when a wiki page carries the
 * exact text, or when a page cites a line range of the expected file whose
 * source bytes contain it. `unknown` when neither is found and an expected
 * source file is missing from the corpus, so a citation could not be checked.
 */
export function measureCompile(corpus: Corpus, variants: EvidenceVariant[]): StageMeasurement {
  for (const variant of variants) {
    if (corpus.wikiPages.some((page) => includesEvidence(page.content, variant.text))) {
      return { stage: "present", via: "wiki-text" };
    }
  }
  for (const variant of variants) {
    if (hasCitedSpan(corpus, variant)) return { stage: "present", via: "cited-span" };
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
  const cited = lineRangeText(source, span.lines.start, span.lines.end);
  return variant.locations.some(
    (loc) => loc.file === span.file && rangesOverlap(loc, span.lines!) && includesEvidence(cited, variant.text),
  );
}

/** Did the exact evidence reach the final (post-budget) context? */
export function measureDelivery(context: DeliveredContext, variants: EvidenceVariant[]): StageMeasurement {
  for (const variant of variants) {
    const via = deliveryVia(context, variant);
    if (via) return { stage: "present", via };
  }
  return { stage: "absent", via: null };
}

function deliveryVia(context: DeliveredContext, variant: EvidenceVariant): DeliveryVia | null {
  if (context.windows.some((window) => windowMatches(window, variant))) return "source-window";
  if (context.texts.some((text) => includesEvidence(text, variant.text))) return "wiki-text";
  return null;
}

function windowMatches(window: DeliveredContext["windows"][number], variant: EvidenceVariant): boolean {
  const covers = (loc: EvidenceLocation) => loc.file === window.file && rangesOverlap(loc, window);
  return variant.locations.some(covers) && includesEvidence(window.text, variant.text);
}
