/**
 * Reconcile a bounded extraction with the source's existing assignments.
 * Discovery is selective, so only an explicit negative for a known slug
 * can retire it. Incomplete answers use the normal failed-source retry path.
 */
import { slugify } from "../utils/markdown.js";
import type { ExtractedConcept } from "../utils/types.js";
import { explicitConceptBudget } from "./concept-policy.js";
import { activeConceptExtractionTool, CONCEPT_EXTRACTION_TOOL, parseConceptExtraction } from "./prompts.js";

/** The re-extraction tool over `base`: an explicit withdrawal list, separate from the model's selected concepts. */
function withWithdrawals(base: typeof CONCEPT_EXTRACTION_TOOL, description = "Prior slugs no longer supported by this source. Return [] if none.") {
  const schema = base.input_schema;
  return {
    ...base,
    input_schema: {
      ...schema,
      properties: {
        ...schema.properties,
        withdrawn_slugs: {
          type: "array" as const,
          items: { type: "string" as const },
          description,
        },
      },
      required: ["concepts", "withdrawn_slugs"],
    },
  };
}

/** The re-extraction tool at the default concept budget (no `maxItems`). */
export const reExtractionTool = withWithdrawals(CONCEPT_EXTRACTION_TOOL);

/** The re-extraction tool for one section of a source, which can speak only for itself. */
export const sectionReExtractionTool = withWithdrawals(CONCEPT_EXTRACTION_TOOL, "Previous slugs that this part of the source does not support. Return [] if none.");

/** The re-extraction tool for the run: {@link reExtractionTool} unless an explicit concept budget adds `maxItems`. */
export function activeReExtractionTool(): typeof reExtractionTool {
  return explicitConceptBudget() === undefined ? reExtractionTool : withWithdrawals(activeConceptExtractionTool());
}

/** Every prior slug must be retained or explicitly withdrawn, never both, and the source must keep a concept. */
export function parseReExtraction(raw: string, previous: readonly string[]): ExtractedConcept[] | undefined {
  const concepts = parseReassessment(raw, previous);
  return concepts?.length ? concepts : undefined;
}

/** What one section says: its concepts, and the slugs it was asked about but neither kept nor withdrew. */
interface SectionAnswer {
  readonly concepts: ExtractedConcept[];
  readonly undecided: readonly string[];
}

/**
 * The answer for one section of a source, which may hold no concept at all;
 * `undefined` when a concept in it is unusable. A slug it both keeps and
 * withdraws is kept, which loses nothing.
 */
export function parseSectionAnswer(raw: string, asked: readonly string[]): SectionAnswer | undefined {
  const concepts = usableConcepts(raw);
  if (!concepts?.every(({ tags = [] }) => tags.every((tag: unknown) => typeof tag === "string"))) return undefined;
  const { withdrawn_slugs: withdrawn } = JSON.parse(raw);
  const decided = new Set([...concepts.map(({ concept }) => slugify(concept)), ...(Array.isArray(withdrawn) ? withdrawn : [])]);
  return { concepts, undecided: asked.filter((slug) => !decided.has(slug)) };
}

/** The concepts of an answer, each with a usable name and summary, or `undefined`. */
function usableConcepts(raw: string): ExtractedConcept[] | undefined {
  const concepts = parseConceptExtraction(raw);
  return concepts?.every(({ concept, summary }) => slugify(concept) && summary.trim()) ? concepts : undefined;
}

/** The concepts of a complete answer, or `undefined`. */
function parseReassessment(raw: string, previous: readonly string[]): ExtractedConcept[] | undefined {
  const concepts = usableConcepts(raw);
  if (!concepts) return undefined;
  const slugs = concepts.map(({ concept }) => slugify(concept));
  const missing = new Set(previous.filter((slug) => !slugs.includes(slug)));
  // Older providers may omit an empty list. Accept that only if all prior
  // concepts were positively accounted for.
  const { withdrawn_slugs: withdrawn = [] } = JSON.parse(raw);
  const isDecided = Array.isArray(withdrawn) && withdrawn.every((slug) => missing.delete(slug)) && missing.size === 0;
  return isDecided ? concepts : undefined;
}
