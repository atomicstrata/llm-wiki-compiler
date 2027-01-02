/**
 * @file src/compiler/extraction-output.ts
 * @description How the extraction prompt asks for its answer on a dedicated
 * extraction endpoint (`LLMWIKI_EXTRACTION_*`). Such an endpoint is sent a
 * schema to decode against and no function tool, and a server need not show
 * that schema to the model. So the prompt names the fields itself, in place of
 * the line that asks for a tool. It names them in words: shown the whole JSON
 * schema, a small model sometimes finds no concept in a very short source.
 * The line is part of the prompt, not added by the provider, so that size
 * limits count it and saved extractions are bound to it.
 */
import { compilerModelScope } from "../sdk/compiler-model-scope.js";
import { readExtractionConfig } from "../utils/extraction-provider.js";
import type { LLMTool } from "../utils/provider.js";
import { PROMPT_VERSION } from "./prompts.js";

const CONCEPT_FIELDS = "Return a JSON object with a `concepts` array. For each concept, include "
  + "`concept` (a human-readable title), `summary` (one line), `is_new` (true if the concept is new to the wiki), "
  + "and `tags` (an array of 2-4 categorical strings).";
const WITHDRAWN_FIELD = " Also include a top-level `withdrawn_slugs` array of strings. Return `[]` if there are none.";

/** Whether extraction goes to the dedicated endpoint; an SDK host's own models never use it. */
function usesDedicatedEndpoint(): boolean {
  return !compilerModelScope() && readExtractionConfig() !== undefined;
}

/** The prompt version of a page written from extracted concepts: the dedicated endpoint's prompt has its own wording. */
export function extractedPagePromptVersion(): string {
  return usesDedicatedEndpoint() ? `${PROMPT_VERSION}-dedicated` : PROMPT_VERSION;
}

/**
 * The line that names the fields of `tool`'s answer, or undefined where the
 * request carries `tool` itself. The other fields are explained further on in
 * the prompt, on every route.
 */
export function dedicatedAnswerLine(tool: LLMTool): string | undefined {
  if (!usesDedicatedEndpoint()) return undefined;
  const asksForWithdrawals = "withdrawn_slugs" in (tool.input_schema.properties as Record<string, unknown>);
  return asksForWithdrawals ? CONCEPT_FIELDS + WITHDRAWN_FIELD : CONCEPT_FIELDS;
}
