/**
 * Cross-source concept merging for the compilation pipeline.
 *
 * Owns the single responsibility of folding per-source extraction results into
 * one {@link MergedConcept} per slug: reconciling metadata across every source
 * that contributes the same concept (most-pessimistic confidence, merged
 * provenance, unioned contradictions) and building the budgeted combined
 * content sent to the page-generation LLM.
 */

import { slugify } from "../utils/markdown.js";
import { verbose } from "../utils/output.js";
import { noteLeftOut } from "../utils/prompt-limit.js";
import {
  budgetSlices,
  formatSlices,
  resolvePromptBudgetChars,
  sourceSlice,
  type SourceSlice,
} from "./prompt-budget.js";
import type { ExtractionResult } from "./deps.js";
import type { ExtractedConcept } from "../utils/types.js";
import type { MergedConcept } from "./types.js";

/**
 * Fresh extraction changes pages, reused metadata only supplies their evidence.
 * Include previous assignments so losing an assignment still updates a page
 * owned by another source. Reconciliation explicitly names additional work.
 */
function affectedPageSlugs(extractions: ExtractionResult[], rebuild: ReadonlySet<string>): Set<string> {
  const affected = new Set(rebuild);
  for (const result of extractions) {
    if (result.reused) continue;
    for (const slug of result.previousConcepts ?? []) affected.add(slug);
    for (const concept of result.concepts) affected.add(slugify(concept.concept));
  }
  return affected;
}

/** The pages of sources that lose saved text in this run: those no other work writes again still need new metadata. */
function ownedByCleaned(extractions: ExtractionResult[]): Set<string> {
  return new Set(extractions.filter((result) => result.cleaned).flatMap((result) => result.concepts.map((concept) => slugify(concept.concept))));
}

/** Add one extracted concept to the slug-indexed merge accumulators. */
function mergeConcept(
  result: ExtractionResult,
  concept: ExtractedConcept,
  bySlug: Map<string, MergedConcept>,
  slicesBySlug: Map<string, SourceSlice[]>,
  rebuildSlugs: ReadonlySet<string>,
): void {
  const slug = slugify(concept.concept);
  const existing = bySlug.get(slug);
  if (existing) {
    existing.concept = reconcileConceptMetadata(existing.concept, concept);
    existing.sourceFiles.push(result.sourceFile);
  } else {
    const entry: MergedConcept = {
      slug,
      concept,
      sourceFiles: [result.sourceFile],
      combinedContent: "",
    };
    if (rebuildSlugs.has(slug)) entry.rebuild = true;
    bySlug.set(slug, entry);
    slicesBySlug.set(slug, []);
  }
  // The old page may repeat the text this contributor loses.
  if (result.cleaned) bySlug.get(slug)!.rebuild = true;
  slicesBySlug.get(slug)!.push(sourceSlice(result.sourceFile, result.sourceContent, concept.spans));
}

/**
 * What two statements about one concept come to, whoever made them.
 *
 * Rules:
 * - summary: the first that is not empty
 * - confidence: min (most pessimistic value wins)
 * - contradictedBy: union by slug (deduplicating on slug identity)
 *
 * `inferredParagraphs` is no longer reconciled — it is derived from the
 * rendered page body at lint time, not from extraction metadata.
 */
export function combineStatements(existing: ExtractedConcept, incoming: ExtractedConcept): ExtractedConcept {
  // A contributor without a summary of its own (its saved text was left out) leaves it to the next one.
  const combined = { ...existing, summary: existing.summary || incoming.summary };

  // Minimum confidence — the weaker statement's score governs the whole page.
  if (typeof incoming.confidence === "number") {
    combined.confidence = typeof existing.confidence === "number"
      ? Math.min(existing.confidence, incoming.confidence)
      : incoming.confidence;
  }

  // Union contradictedBy entries, deduplicating by slug.
  const refs = [...(existing.contradictedBy ?? [])];
  const seenSlugs = new Set(refs.map((r) => r.slug));
  for (const ref of incoming.contradictedBy ?? []) {
    if (!seenSlugs.has(ref.slug)) {
      refs.push(ref);
      seenSlugs.add(ref.slug);
    }
  }
  combined.contradictedBy = refs.length > 0 ? refs : undefined;

  return combined;
}

/**
 * Reconcile metadata from a later-extracted concept into an existing merged entry.
 * Called when multiple sources contribute the same slug: {@link combineStatements},
 * and `merged` is the canonical provenance state once two sources are involved.
 */
export function reconcileConceptMetadata(
  existing: ExtractedConcept,
  incoming: ExtractedConcept,
): ExtractedConcept {
  return { ...combineStatements(existing, incoming), provenanceState: "merged" };
}

/** Give every page that will be generated the text of its sources, within the prompt budget. */
function addCombinedContent(bySlug: ReadonlyMap<string, MergedConcept>, slicesBySlug: ReadonlyMap<string, SourceSlice[]>): void {
  const budget = resolvePromptBudgetChars();
  for (const merged of bySlug.values()) {
    if (merged.refresh) continue;
    const slices = slicesBySlug.get(merged.slug) ?? [];
    merged.sourceSlices = budgetSlices(merged.concept.concept, slices);
    merged.combinedContent = formatSlices(merged.sourceSlices);
    for (const { file, cutBytes = 0 } of merged.sourceSlices) {
      noteLeftOut({ prompt: "page", name: merged.slug, part: "source-text", from: file, bytes: cutBytes });
    }
    verbose(
      `concept ${merged.slug}: ${slices.length} source(s), ` +
      `${merged.combinedContent.length} chars combined (budget ${budget})`,
    );
  }
}

/**
 * Merge extractions so each concept slug maps to ALL contributing sources.
 * When sources A and B both extract concept X, the LLM receives combined
 * content from both sources, producing a single page that reflects all
 * contributing material rather than just the last source processed.
 * Metadata is reconciled across all contributing concepts via
 * reconcileConceptMetadata so contradictions from later sources are not lost.
 *
 * Combined content is then run through {@link buildBudgetedCombinedContent}
 * so popular concepts that appear in many overlapping sources do not blow
 * past the LLM provider's context window (issue #39). When the raw total
 * fits the budget, the output is byte-identical to the previous unbudgeted
 * concatenation. Slugs in `rebuildSlugs` carry a clean-rebuild marker so page
 * rendering does not feed stale content from removed sources back to the LLM.
 * Reused contributors participate only in affected concepts, without widening
 * the page set to their unrelated assignments, unless they lose saved text in
 * this run: then their other pages are listed too, marked `refresh`.
 */
export function mergeExtractions(
  extractions: ExtractionResult[],
  frozenSlugs: Set<string>,
  rebuildSlugs: ReadonlySet<string> = new Set(),
): MergedConcept[] {
  const bySlug = new Map<string, MergedConcept>();
  const slicesBySlug = new Map<string, SourceSlice[]>();
  const affected = affectedPageSlugs(extractions, rebuildSlugs);
  const cleaned = ownedByCleaned(extractions);

  for (const result of extractions) {
    if (result.concepts.length === 0) continue;

    for (const concept of result.concepts) {
      const slug = slugify(concept.concept);
      if (frozenSlugs.has(slug) || !(affected.has(slug) || cleaned.has(slug))) continue;
      mergeConcept(result, concept, bySlug, slicesBySlug, rebuildSlugs);
      const merged = bySlug.get(slug)!;
      if (!affected.has(slug)) merged.refresh = [...merged.refresh ?? [], ...concept.tags ?? []];
    }
  }

  addCombinedContent(bySlug, slicesBySlug);
  return Array.from(bySlug.values());
}
