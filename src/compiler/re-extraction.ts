/**
 * Reconcile a bounded extraction with the source's existing assignments.
 * Discovery is selective, so only an explicit negative for a known slug
 * can retire it. Incomplete answers use the normal failed-source retry path.
 */
import { slugify } from "../utils/markdown.js";
import { CONCEPT_EXTRACTION_TOOL, parseConceptExtraction } from "./prompts.js";

const schema = CONCEPT_EXTRACTION_TOOL.input_schema;

/** Require an explicit list, separate from the model's selected concepts. */
export const reExtractionTool = {
  ...CONCEPT_EXTRACTION_TOOL,
  input_schema: {
    ...schema,
    properties: {
      ...schema.properties,
      withdrawn_slugs: {
        type: "array" as const,
        items: { type: "string" as const },
        description: "Prior slugs no longer supported by this source. Return [] if none.",
      },
    },
    required: ["concepts", "withdrawn_slugs"],
  },
};

/** Every prior slug must be retained or explicitly withdrawn, never both. */
export function parseReExtraction(raw: string, previous: readonly string[]) {
  const concepts = parseConceptExtraction(raw);
  if (!concepts?.length) return undefined;
  const missing = new Set(previous);
  for (const item of concepts) {
    const slug = slugify(item.concept);
    if (!slug || !item.summary.trim()) return undefined;
    missing.delete(slug);
  }
  // Older providers may omit an empty list. Accept that only if all prior
  // concepts were positively accounted for.
  const { withdrawn_slugs: withdrawn = [] } = JSON.parse(raw);
  if (!Array.isArray(withdrawn)) return undefined;
  for (const slug of withdrawn) {
    if (typeof slug !== "string" || !missing.delete(slug)) return undefined;
  }
  return missing.size ? undefined : concepts;
}
