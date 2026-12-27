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
import type { TextSpan } from "../utils/types.js";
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

/** Stands between two parts of a source when what lies between them is not shown. It has no line number, so it cannot be cited. */
const GAP_MARKER = "[…lines not shown…]";

/** The same after a part that ends inside a long line. */
const LINE_GAP_MARKER = "[…rest of the line not shown…]";

/** That mark with the line number after it, if the text was not cut right there. */
const LINE_GAP_PATTERN = /\n\[…rest of the line not shown…\](?:\n *\d+ \| )?/g;

/** A run of source lines inside a slice. */
interface LineRun {
  readonly at: number;
  readonly line: number;
}

/** A single source's contribution to the combined per-concept content. */
export interface SourceSlice {
  /** Source filename (e.g. "ml-paper.md") shown as a section header in the prompt. */
  file: string;
  /** Raw extracted source content, before any budgeting. */
  content: string;
  /** Where in {@link content} each separate run of source lines starts, and the source line it starts on; absent for a whole source. */
  runs?: readonly LineRun[];
  /** How much of the source {@link budgetSlices} cut off, in UTF-8 bytes; absent when nothing. */
  cutBytes?: number;
}

/** What a page is given of a source: the parts that named its concept, or all of it. */
export function sourceSlice(file: string, text: string, spans?: readonly TextSpan[]): SourceSlice {
  if (!spans) return { file, content: text };
  const runs: LineRun[] = [];
  let content = "";
  for (const { start, end } of spans) {
    runs.push({ at: content.length, line: text.slice(0, start).split("\n").length });
    content += text.slice(start, end);
  }
  // A line break at the end would number the line after it, which is not shown.
  const isCutShort = spans.at(-1)!.end < text.length;
  return { file, content: isCutShort ? content.replace(/\n$/, "") : content, runs };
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
function numberLines(content: string, first = 1): string {
  const lines = content.split("\n");
  const width = String(first + lines.length - 1).length;
  return lines
    .map((line, i) => `${String(first + i).padStart(width)} | ${line}`)
    .join("\n");
}

/** A slice's text with the line numbers of its source, and a mark wherever lines between its parts are not shown. */
export function numberSlice(slice: SourceSlice): string {
  if (!slice.runs) return numberLines(slice.content);
  const isCut = slice.cutBytes !== undefined;
  const text = sourceTextOf(slice);
  const runs = slice.runs.filter(({ at }) => at === 0 || at < text.length);
  const parts = runs.map(({ at, line }, index) => {
    const next = runs[index + 1];
    const part = text.slice(at, next?.at);
    // As in `sourceSlice`: the line after a part is not shown.
    const numbered = numberLines(next || isCut ? part.replace(/\n$/, "") : part, line);
    return next ? `${numbered}\n${part.endsWith("\n") ? GAP_MARKER : LINE_GAP_MARKER}\n` : numbered;
  });
  return parts.join("") + (isCut ? TRUNCATION_MARKER : "");
}

/** Text from {@link numberSlice} as it is in its source. */
export function withoutLineNumbers(numbered: string): string {
  return numbered.replaceAll(`\n${GAP_MARKER}\n`, "\n").replaceAll(LINE_GAP_PATTERN, "").replace(/^ *\d+ \| /gm, "");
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
  return slices.map((s) => sourceBlock(s.file, numberSlice(s))).join("\n\n");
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
