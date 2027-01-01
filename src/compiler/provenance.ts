/**
 * Helpers for surfacing provenance metadata during compilation.
 *
 * Keeps the compile orchestrator small by isolating the logic that copies
 * confidence/contradiction signals from extracted concepts onto wiki page
 * frontmatter and emits compile-time warnings when contradictions are
 * reported.
 */

import * as output from "../utils/output.js";
import { resolveActiveModelId } from "../utils/provider.js";
import { PROMPT_VERSION } from "./prompts.js";
import { promptModifierPairs } from "./prompt-modifiers.js";
import type { ExtractedConcept } from "../utils/types.js";

/**
 * Stamp compile-time lineage onto a page's frontmatter: the model id that the
 * active provider would use, the named prompt-contract version, and the prompt
 * modifiers the run selected.
 *
 * `promptVersion` names the prompt IMPLEMENTATION, so it is identical for a page
 * compiled with `--lang` and one compiled without. `promptModifiers` is what
 * separates them, and it is omitted entirely when none were selected so a page
 * from a default run keeps exactly the frontmatter it has today. Written when
 * the page is (re)generated, so it records the model/prompt that actually
 * produced the page's current content — unlike an export-time env read, which
 * can attribute a page to a model that never touched it. Surfaced per-page in
 * the JSON export (`ExportPage.modelId` / `promptVersion`).
 * @param fields - Mutable frontmatter record being assembled for a page.
 * @param promptVersion - The prompt version, where it is not the usual one.
 */
export function addModelProvenanceMeta(fields: Record<string, unknown>, promptVersion: string = PROMPT_VERSION): void {
  fields.modelId = resolveActiveModelId();
  fields.promptVersion = promptVersion;
  const modifiers = promptModifierPairs();
  if (modifiers.length > 0) fields.promptModifiers = modifiers;
}

/**
 * Copy provenance metadata fields from an extracted concept onto the
 * frontmatter record, omitting fields the LLM did not provide so existing
 * pages without these fields stay clean.
 * @param fields - Mutable frontmatter record being assembled for a page.
 * @param concept - Source concept whose provenance metadata to apply.
 */
export function addProvenanceMeta(
  fields: Record<string, unknown>,
  concept: ExtractedConcept,
): void {
  if (typeof concept.confidence === "number") {
    fields.confidence = concept.confidence;
  }
  if (concept.provenanceState) {
    fields.provenanceState = concept.provenanceState;
  }
  if (concept.contradictedBy && concept.contradictedBy.length > 0) {
    fields.contradictedBy = concept.contradictedBy;
  }
}

/**
 * Print a compile-time warning when a concept reports contradictions with
 * other pages. Returns silently when there is nothing to report.
 * @param conceptTitle - Human-readable title of the concept being compiled.
 * @param concept - The extracted concept whose contradictions to surface.
 */
export function reportContradictionWarnings(
  conceptTitle: string,
  concept: ExtractedConcept,
): void {
  const refs = concept.contradictedBy;
  if (!refs || refs.length === 0) return;
  const slugs = refs.map((r) => r.slug).join(", ");
  output.status(
    "!",
    output.warn(`Contradiction reported on "${conceptTitle}" — conflicts with: ${slugs}`),
  );
}
