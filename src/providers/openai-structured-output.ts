/**
 * Schema-constrained tool requests for OpenAI-compatible endpoints that serve
 * schema decoding but not function calls.
 *
 * The caller's schema is sent intact as a non-strict `response_format` and the
 * reply is validated locally. `strict: true` is not claimed: it obliges the
 * endpoint to reject any schema outside OpenAI's strict subset (every property
 * required, no extra properties, no array bounds), and the concept schema keeps
 * optional fields. Servers that decode against the schema still do; local
 * validation is the authority either way. Constrained decoding alone must not
 * turn a refusal, a truncation or bad JSON into empty data, and failure
 * messages never echo response text because it may carry source content.
 */
import type OpenAI from "openai";
import type { ValidateFunction } from "ajv";
import { requireOnUse } from "../utils/require-on-use.js";
import type { LLMTool } from "../utils/provider.js";
import { OpenAIRequestConfigError } from "./openai-request.js";

/** How a provider asks for structured tool output. */
export type OpenAIToolMode = "function" | "json_schema";

/** Response contract and independent validator for one schema-mode request. */
export interface SchemaToolRequest {
  validate: ValidateFunction;
  responseFormat: { type: "json_schema"; json_schema: { name: string; schema: Record<string, unknown>; strict: false } };
}

/** Compile lazily: only schema-mode calls pay for loading the validator. */
function compileSchema(schema: Record<string, unknown>): ValidateFunction {
  const { default: Ajv } = requireOnUse<typeof import("ajv")>("ajv");
  return new Ajv({ allErrors: true, strict: false }).compile(schema);
}

/** Prepare exactly one JSON response contract before any network request. */
export function schemaToolRequest(tools: LLMTool[]): SchemaToolRequest {
  if (tools.length !== 1) {
    throw new OpenAIRequestConfigError("json_schema tool mode requires exactly one tool.");
  }
  const [tool] = tools;
  let validate: ValidateFunction;
  try { validate = compileSchema(tool.input_schema); } catch {
    throw new OpenAIRequestConfigError("Invalid JSON schema for structured tool output.");
  }
  return { validate, responseFormat: {
    type: "json_schema",
    json_schema: { name: tool.name, schema: tool.input_schema, strict: false },
  } };
}

/** Return unmodified valid JSON, or throw a non-retryable error that never quotes the reply. */
export function validatedSchemaOutput(response: OpenAI.ChatCompletion, validate: ValidateFunction): string {
  const choice = response?.choices?.[0];
  const message = choice?.message;
  const content = message?.content;
  if (choice?.finish_reason !== "stop" || message?.refusal || typeof content !== "string" || !content.trim()) {
    throw new OpenAIRequestConfigError("Structured tool output was refused, empty or incomplete.");
  }
  let value: unknown;
  try { value = JSON.parse(content); } catch {
    throw new OpenAIRequestConfigError("Structured tool output is not valid JSON.");
  }
  if (!validate(value)) {
    throw new OpenAIRequestConfigError("Structured tool output does not match the requested schema.");
  }
  return content;
}
