/**
 * LLM-driven wiki page selection.
 *
 * Exposes {@link selectPages}, which asks the model (via a provider-agnostic
 * `tool_use` schema) to pick the most relevant wiki pages for a question from a
 * rendered index. Extracted from `commands/query.ts` so the search-retrieval
 * pipeline can reuse it WITHOUT importing the query command module — that import
 * direction closed a `query.ts ⇄ retrieval.ts` cycle once the query path began
 * hydrating answers through the retrieval module's `loadSelectedRefs`.
 */

import { callClaude } from "../utils/llm.js";
import type { LLMTool } from "../utils/provider.js";
import { QUERY_PAGE_LIMIT } from "../utils/constants.js";

/** The selection tool's description, without any page limit. */
const SELECTION_DESCRIPTION = "Select the most relevant wiki pages to answer a question";

/** Tool schema for page selection (provider-agnostic). */
export const PAGE_SELECTION_TOOL: LLMTool = {
  name: "select_pages",
  description: SELECTION_DESCRIPTION,
  input_schema: {
    type: "object" as const,
    properties: {
      pages: {
        type: "array",
        items: {
          type: "string",
          description: "Qualified page id of a relevant wiki page (e.g. 'concepts/llm-knowledge-bases')",
        },
        maxItems: QUERY_PAGE_LIMIT,
      },
      reasoning: {
        type: "string",
        description: "Brief explanation of why these pages were selected",
      },
    },
    required: ["pages", "reasoning"],
  },
};

/**
 * {@link PAGE_SELECTION_TOOL} for one call. A query passes its configured page
 * limit, which sets `maxItems` and is stated in the description; `search` passes
 * none and gets the tool unchanged.
 */
function pageSelectionTool(queryPageLimit?: number): LLMTool {
  if (queryPageLimit === undefined) return PAGE_SELECTION_TOOL;
  const schema = PAGE_SELECTION_TOOL.input_schema as { properties: { pages: object } };
  return {
    ...PAGE_SELECTION_TOOL,
    description: `${SELECTION_DESCRIPTION} (at most ${queryPageLimit})`,
    input_schema: {
      ...schema,
      properties: { ...schema.properties, pages: { ...schema.properties.pages, maxItems: queryPageLimit } },
    },
  };
}

/** Parsed result of an LLM page-selection call. */
export interface PageSelectionResult {
  pages: string[];
  reasoning: string;
}

/**
 * Select the most relevant wiki pages for a question using Claude tool_use.
 * @param question - The user's natural language question.
 * @param indexContent - The full text of wiki/index.md (or a filtered index).
 * @param queryPageLimit - A query's page limit; omitted by `search`.
 * @returns Parsed page ids, each once, and reasoning from the model. Not every
 *   provider enforces `maxItems`, so there can be more than the limit: a query
 *   applies it after dropping unknown ids.
 */
export async function selectPages(
  question: string,
  indexContent: string,
  queryPageLimit?: number,
): Promise<PageSelectionResult> {
  const systemPrompt =
    "You are a knowledge base assistant. Given a question and a wiki index, select the most relevant pages.";

  // Index first, question last: without embeddings the index is identical
  // across queries, so this keeps it a prompt prefix every query shares.
  const userMessage = `Wiki Index:\n${indexContent}\n\nQuestion: ${question}`;

  const rawResult = await callClaude({
    purpose: "query.select-pages",
    system: systemPrompt,
    messages: [{ role: "user", content: userMessage }],
    tools: [pageSelectionTool(queryPageLimit)],
  });

  try {
    const parsed = JSON.parse(rawResult);
    const ids: string[] = Array.isArray(parsed.pages)
      ? parsed.pages.filter((p: unknown) => typeof p === "string")
      : [];
    return {
      pages: [...new Set(ids)],
      reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning : "No reasoning provided",
    };
  } catch {
    return { pages: [], reasoning: "Failed to parse page selection response" };
  }
}
