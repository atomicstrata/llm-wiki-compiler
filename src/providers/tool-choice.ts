/**
 * Tool selection for structured (tool) calls.
 *
 * Providers force a tool call by default so extraction always returns a tool
 * result. Some models reject forced selection with HTTP 400: Claude Sonnet 5.5,
 * Claude Opus 5.5 and Claude Fable 5.1/5.2 on the Anthropic API, and Sonnet
 * behind a Bedrock Converse gateway. Those need `auto`, set per provider.
 */

/** `any` forces a tool call; `auto` lets the model choose, for models that reject forcing. */
export type ToolChoiceMode = "any" | "auto";

/** Read a tool-choice setting from the named environment variable, defaulting to `any`. */
export function resolveToolChoice(variable: string): ToolChoiceMode {
  const value = process.env[variable]?.trim() || "any";
  if (value !== "any" && value !== "auto") throw new Error(`${variable} must be any or auto`);
  return value;
}
