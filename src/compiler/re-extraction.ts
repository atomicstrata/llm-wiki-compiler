/**
 * Reconcile a bounded extraction with the source's existing assignments.
 * Discovery is selective, so only an explicit negative for a known slug
 * can retire it. Incomplete answers use the normal failed-source retry path.
 */
import { slugify } from "../utils/markdown.js";
import { explicitConceptBudget } from "./concept-policy.js";
import { activeConceptExtractionTool, CONCEPT_EXTRACTION_TOOL, parseConceptExtraction } from "./prompts.js";

/** The re-extraction tool over `base`: an explicit withdrawal list, separate from the model's selected concepts. */
function withWithdrawals(base: typeof CONCEPT_EXTRACTION_TOOL) {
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
          description: "Prior slugs no longer supported by this source. Return [] if none.",
        },
      },
      required: ["concepts", "withdrawn_slugs"],
    },
  };
}

/** The re-extraction tool at the default concept budget (no `maxItems`). */
export const reExtractionTool = withWithdrawals(CONCEPT_EXTRACTION_TOOL);

/** The re-extraction tool for the run: {@link reExtractionTool} unless an explicit concept budget adds `maxItems`. */
export function activeReExtractionTool(): typeof reExtractionTool {
  return explicitConceptBudget() === undefined ? reExtractionTool : withWithdrawals(activeConceptExtractionTool());
}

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
