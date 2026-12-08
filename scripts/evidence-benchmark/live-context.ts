/**
 * Renders an arm's delivered context as the text shown to the answer model,
 * and checks which required evidence spans that exact text delivered.
 *
 * The rendered text is what the model sees, so the run archives it verbatim
 * and hashes it per case and arm; the delivery check reads the same
 * `DeliveredContext` the harness scores, never a second retrieval. A span is
 * `located` only when the expected file's own lines, restricted to the lines the
 * window shares with the span's lines, contain its exact text (the harness's
 * `source-window` rule). Text that appears only in a pack text field is the
 * weaker `text-only`, and is never reported as located.
 */
import type { DeliveredContext } from "./types.js";

/** One further span a synthesis case needs beyond the harness's primary span. */
export interface RequiredSpan { file: string; text: string; start: number; end: number }

/** `located`: every span matched inside its own file and lines. `text-only`: all delivered but some only as pack text. */
export type SpanDelivery = "located" | "text-only" | "missing";

/** Pack text blocks first, then source windows labelled with their file and line range. */
export function renderContext(context: DeliveredContext): string {
  const texts = context.texts.filter((t) => t.trim() !== "");
  const windows = context.windows.map((w) => `[${w.file}:${w.start}-${w.end}]\n${w.text}`);
  return [...texts, ...windows].join("\n\n");
}

/** Fill `{context}` and `{question}` in one pass, so placeholder-looking text inside an inserted value stays verbatim. */
export function fillTemplate(template: string, values: { context: string; question: string }): string {
  return template.replace(/\{(context|question)\}/g, (_match, name: "context" | "question") => values[name]);
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The window's lines that fall inside the span's lines, joined; empty when they share none. */
function sharedLines(window: DeliveredContext["windows"][number], span: RequiredSpan): string {
  const first = Math.max(window.start, span.start);
  const last = Math.min(window.end, span.end);
  if (first > last) return "";
  return window.text.split("\n").slice(first - window.start, last - window.start + 1).join(" ");
}

function isLocated(context: DeliveredContext, span: RequiredSpan): boolean {
  const want = collapse(span.text);
  return context.windows.some((w) => w.file === span.file && collapse(sharedLines(w, span)).includes(want));
}

function isTextOnly(context: DeliveredContext, span: RequiredSpan): boolean {
  const want = collapse(span.text);
  return context.texts.some((t) => collapse(t).includes(want));
}

/** Delivery of every extra required span; `located` when a case has none. */
export function spanDelivery(context: DeliveredContext, spans: RequiredSpan[]): SpanDelivery {
  if (spans.every((span) => isLocated(context, span))) return "located";
  return spans.every((span) => isLocated(context, span) || isTextOnly(context, span)) ? "text-only" : "missing";
}
