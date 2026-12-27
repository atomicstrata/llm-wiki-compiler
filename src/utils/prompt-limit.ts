/**
 * @file src/utils/prompt-limit.ts
 * @description The most one model request of a compile may hold
 * (`maxPromptBytes`), and the list of what was left out to stay within it.
 *
 * The limit is in UTF-8 bytes because services limit requests in bytes, and one
 * character of Chinese, Japanese or Korean takes about three. It covers the
 * text that is sent: the system text, every message and the tool as JSON. JSON
 * escaping and whatever a provider adds around the request are not counted.
 *
 * `compiler/prompt-fit.ts` makes each request fit. {@link assertRequestFits} is
 * checked again where every request leaves (`utils/llm.ts`), so a request that
 * nothing made fit is refused and never sent.
 *
 * What is left out depends only on the project's files and the options, never
 * on which request finishes first, so a second attempt sends the same requests.
 *
 * The limit and the list live in `AsyncLocalStorage`, like a run's other
 * settings (`record-time.ts`), so overlapping compiles stay apart.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** What a request is for: reading one source, writing one page, or writing one seed page. */
export type LimitedPrompt = "source" | "page" | "seed-page";

/** A kind of text that can be left out of a request. */
export type LeftOutPart =
  | "source-text"
  | "existing-page"
  | "related-page"
  | "index-summaries"
  | "index-titles"
  | "earlier-titles"
  | "link-targets";

/** One piece of text left out of one request. It never holds the text itself. */
export interface LeftOutOfPrompt {
  readonly prompt: LimitedPrompt;
  /** The source being read, or the slug of the page being written. */
  readonly name: string;
  readonly part: LeftOutPart;
  /** The source or page the text belongs to; only for `source-text` and `related-page`. */
  readonly from?: string;
  /** How much was left out, in UTF-8 bytes. */
  readonly bytes: number;
}

/** The parts of a chat request that count toward the limit. */
export interface CountedRequest {
  readonly system: string;
  readonly messages: readonly { readonly content: string }[];
  readonly tools?: readonly unknown[];
}

/** A request that cannot fit, and the bytes its required text takes. */
export interface OversizedPrompt {
  readonly prompt: LimitedPrompt | "request";
  readonly name: string;
  readonly bytes: number;
  /** For a `page`: how many sources it is written from. */
  readonly sources?: number;
}

/** Raised before a request is sent when its required text alone is over the limit. */
export class PromptLimitError extends Error {
  /** What a host compares; the message may change. */
  // Read by hosts of the SDK, not by this package.
  // fallow-ignore-next-line unused-class-member
  readonly code = "prompt_limit_exceeded";

  constructor(readonly limit: number, readonly prompts: readonly OversizedPrompt[]) {
    const needs = prompts.map(({ prompt, name, bytes }) => `${prompt} ${name} (needs ${bytes})`).join(", ");
    super(`maxPromptBytes is ${limit}, too small for: ${needs}. Raise the limit, or read long sources in sections (sectionBytes).`);
    this.name = "PromptLimitError";
  }
}

interface LimitRun {
  readonly limit: number;
  readonly leftOut: Map<string, LeftOutOfPrompt>;
}

const limitScope = new AsyncLocalStorage<LimitRun | undefined>();

/** The size of `text` in UTF-8 bytes. */
export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf-8");
}

/** The start of `text` in at most `room` UTF-8 bytes, ending between two characters. */
export function utf8Start(text: string, room: number): string {
  const bytes = Buffer.from(text, "utf-8");
  if (bytes.length <= room) return text;
  let end = Math.max(0, Math.floor(room));
  // A byte of the form 10xxxxxx continues a character, so the cut moves back to that character's start.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return bytes.toString("utf-8", 0, end);
}

/** The size of a request as the limit counts it. */
export function requestBytes({ system, messages, tools = [] }: CountedRequest): number {
  const texts = [system, ...messages.map(({ content }) => content), ...tools.map((tool) => JSON.stringify(tool))];
  return texts.reduce((sum, text) => sum + utf8Bytes(text), 0);
}

/** Refuse a limit that is not a positive whole number; `undefined` means "no limit". */
export function assertPromptLimit(limit: number | undefined): void {
  if (limit === undefined || (Number.isSafeInteger(limit) && limit > 0)) return;
  throw new Error("maxPromptBytes must be a positive whole number of bytes");
}

/** The running compile's limit, or `undefined` when it has none. */
export function promptLimit(): number | undefined {
  return limitScope.getStore()?.limit;
}

/** Whether `request` is over the running compile's limit. */
export function overLimit(request: CountedRequest): boolean {
  const limit = promptLimit();
  return limit !== undefined && requestBytes(request) > limit;
}

/** Refuse a request over the running compile's limit. */
export function assertRequestFits(request: CountedRequest, name: string): void {
  if (overLimit(request)) throw new PromptLimitError(promptLimit()!, [{ prompt: "request", name, bytes: requestBytes(request) }]);
}

/** Record text left out of a request. Text of the same kind and origin left out in two steps is one entry. */
export function noteLeftOut(entry: LeftOutOfPrompt): void {
  const run = limitScope.getStore();
  if (!run || entry.bytes === 0) return;
  const key = JSON.stringify([entry.prompt, entry.name, entry.part, entry.from ?? ""]);
  run.leftOut.set(key, { ...entry, bytes: entry.bytes + (run.leftOut.get(key)?.bytes ?? 0) });
}

/**
 * Run one compile under `limit`. With a limit, the result also says what was
 * left out (`leftOut`, sorted, empty when nothing was); without one it is
 * returned as it is.
 */
export async function withPromptLimit<T extends object>(limit: number | undefined, run: () => Promise<T>): Promise<T & { leftOut?: LeftOutOfPrompt[] }> {
  assertPromptLimit(limit);
  if (limit === undefined) return limitScope.run(undefined, run);
  const leftOut: LimitRun["leftOut"] = new Map();
  const result = await limitScope.run({ limit, leftOut }, run);
  const keys = [...leftOut.keys()].sort();
  return { ...result, leftOut: keys.map((key) => leftOut.get(key)!) };
}
