/**
 * Per-concept prompt-budget enforcement (issue #39).
 *
 * When the same concept is extracted from many overlapping sources, the
 * page-generation prompt would otherwise concatenate every full source
 * — linear in source count — and reliably blow past the LLM provider's
 * context window. This module clips each contributing source's slice to
 * a fair share of a configurable total budget and emits a single warning
 * when truncation kicks in.
 *
 * The fix is deliberately defensive (proportional truncation) rather than
 * smart (semantic ranking / summarisation). It prevents crashes while a
 * deeper retrieval-driven solution is designed.
 */

import * as output from "../utils/output.js";
import { promptLimit, utf8Bytes } from "../utils/prompt-limit.js";
import { compilerModelScope } from "../sdk/compiler-model-scope.js";
import {
  DEFAULT_PROMPT_BUDGET_CHARS,
  PROMPT_BUDGET_ENV_VAR,
} from "../utils/constants.js";

/** Marker appended to a source slice when it was truncated to fit the budget. */
const TRUNCATION_MARKER = "\n\n[…truncated for prompt budget — see #39…]";

/**
 * The least room after its frontmatter for each text that shares a request
 * under a prompt limit, line numbers and marker included; a shorter one takes
 * only its size. A request with less is refused, so a page never lists a
 * source of which nothing but the frontmatter was sent.
 */
export const LEAST_BODY_BYTES = 500;

/** Frontmatter at the start of a text, with or without line numbers. */
export const FRONTMATTER = /^(?: *\d+ \| )?---\r?\n[^]*?\n(?: *\d+ \| )?---(?=\r?\n|$)/;

/** A single source's contribution to the combined per-concept content. */
export interface SourceSlice {
  /** Source filename (e.g. "ml-paper.md") shown as a section header in the prompt. */
  file: string;
  /** Raw extracted source content, before any budgeting. */
  content: string;
  /** How much of the source {@link budgetSlices} cut off, in UTF-8 bytes; absent when nothing. */
  cutBytes?: number;
}

/**
 * Resolve the active prompt-budget character cap. Reads the
 * `LLMWIKI_PROMPT_BUDGET_CHARS` env var when present and parseable; falls
 * back to `DEFAULT_PROMPT_BUDGET_CHARS`. Invalid values (non-numeric or
 * <= 0) are ignored so a typo can't accidentally truncate every prompt
 * to nothing.
 */
export function resolvePromptBudgetChars(): number {
  const scope = compilerModelScope();
  if (scope) return scope.content.promptBudgetChars ?? DEFAULT_PROMPT_BUDGET_CHARS;
  const raw = process.env[PROMPT_BUDGET_ENV_VAR];
  if (!raw) return DEFAULT_PROMPT_BUDGET_CHARS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_PROMPT_BUDGET_CHARS;
  return parsed;
}

/**
 * Combine per-source slices into the single content blob the LLM prompt
 * receives, applying a fair-share budget when the raw total would exceed
 * the configured ceiling. When no truncation is needed the output is
 * byte-identical to the previous unbudgeted concatenation, so existing
 * compile output is unchanged for typical workloads.
 *
 * @param concept - Human-readable concept title (used in the warning only).
 * @param slices - One entry per contributing source, in arrival order.
 * @returns The combined content string suitable for buildPagePrompt.
 */
export function buildBudgetedCombinedContent(
  concept: string,
  slices: SourceSlice[],
): string {
  return formatSlices(budgetSlices(concept, slices));
}

/** The slices of {@link buildBudgetedCombinedContent}, before they are joined. */
export function budgetSlices(concept: string, slices: SourceSlice[]): SourceSlice[] {
  const budget = resolvePromptBudgetChars();
  const totalRaw = slices.reduce((sum, s) => sum + s.content.length, 0);

  if (totalRaw <= budget) return slices;

  const perSource = Math.max(1, Math.floor(budget / slices.length));
  const kept = slices.map(({ content }) => keptChars(content, perSource));
  const cut = kept.filter((chars, index) => slices[index]!.content.length > chars);
  if (promptLimit() === undefined) warnTruncation(concept, totalRaw, slices.length, eachTo(perSource), budget);
  else if (cut.length > 0) warnTruncation(concept, totalRaw, slices.length, `${cut.length} of them to at most ${Math.max(...cut).toLocaleString()} chars`, budget);

  return slices.map((s, index) =>
    s.content.length > kept[index]!
      ? { ...s, content: s.content.slice(0, kept[index]) + TRUNCATION_MARKER, cutBytes: utf8Bytes(s.content.slice(kept[index])) }
      : s,
  );
}

/** How much of `content` stays: its share, or more in a run with a prompt limit, which promises some of every source's text. */
function keptChars(content: string, share: number): number {
  if (promptLimit() === undefined) return share;
  const kept = Math.max(share, (FRONTMATTER.exec(content)?.[0].length ?? 0) + LEAST_BODY_BYTES);
  // Not between the two halves of one character.
  return content.codePointAt(kept - 1)! > 0xffff ? kept - 1 : kept;
}

/**
 * Prepend right-aligned 1-indexed line numbers to each line of source content.
 * Gives the LLM explicit anchors so its ^[file.md:N-M] citations are accurate.
 */
export function numberLines(content: string): string {
  const lines = content.split("\n");
  const width = String(lines.length).length;
  return lines
    .map((line, i) => `${String(i + 1).padStart(width)} | ${line}`)
    .join("\n");
}

/**
 * Clip a single source's content to the active prompt budget and prepend line
 * numbers, so a prompt that asks the model for line spans actually shows the
 * model numbered lines (and never exceeds the budget). Used by the rule
 * extractor, which feeds one source per call rather than a merged concept.
 *
 * @param file - Source filename, for the truncation warning only.
 * @param content - Raw source content.
 * @returns Numbered (and, when over budget, truncated) content.
 */
export function budgetAndNumberSource(file: string, content: string): string {
  const budget = resolvePromptBudgetChars();
  if (content.length <= budget) {
    return numberLines(content);
  }
  warnTruncation(file, content.length, 1, eachTo(budget), budget);
  return numberLines(content.slice(0, budget) + TRUNCATION_MARKER);
}

/** The slice's source text, without the marker {@link budgetSlices} ends a cut one with. */
export function sourceTextOf({ content, cutBytes }: SourceSlice): string {
  return cutBytes === undefined ? content : content.slice(0, -TRUNCATION_MARKER.length);
}

/** One source's numbered text under the `--- SOURCE: ---` header the LLM is taught to read. */
export function sourceBlock(file: string, numberedText: string): string {
  return `--- SOURCE: ${file} ---\n\n${numberedText}`;
}

/** Render the slice list, each under its own header. */
export function formatSlices(slices: readonly SourceSlice[]): string {
  return slices.map((s) => sourceBlock(s.file, numberLines(s.content))).join("\n\n");
}

/** The usual cut, as {@link warnTruncation} says it. */
function eachTo(chars: number): string {
  return `each source to ~${chars.toLocaleString()} chars`;
}

/** Emit a single, actionable warning when the budget kicks in for a concept. `cut` says what is cut to which length. */
function warnTruncation(
  concept: string,
  totalRaw: number,
  sourceCount: number,
  cut: string,
  budget: number,
): void {
  output.status(
    "!",
    output.warn(
      `Combined source content for "${concept}" (${totalRaw.toLocaleString()} chars across ` +
        `${sourceCount} sources) exceeds the ${budget.toLocaleString()}-char prompt budget; ` +
        `truncating ${cut}. ` +
        `Raise via ${PROMPT_BUDGET_ENV_VAR} when running against larger-context models.`,
    ),
  );
}
