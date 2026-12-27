/**
 * @file test/fixtures/provider-double.ts
 * @description The ONE installer of a deterministic provider double for
 * compile tests (no network): the extraction tool call and page completion
 * answer from caller-supplied functions, streamed page calls optionally too,
 * the embedding refresh is a no-op and console output is silenced. Each
 * caller keeps its own call log inside the answer functions it passes, so
 * the batch double (a call counter, prompt-digest bodies, streams answered)
 * and the classic empty-extraction double (recorded prompts, numbered
 * bodies, streams left alone) share the installation without changing what
 * either one answers.
 */

import { vi, type Mock } from "bun:test";
import { AnthropicProvider } from "../../src/providers/anthropic.js";
import * as embeddings from "../../src/utils/embeddings.js";
import type { LLMMessage } from "../../src/utils/provider.js";

/** How a double answers: one extraction answer per prompt and one page body per call. */
export interface DoubleAnswers {
  /** The extraction tool's answer for one system prompt. */
  extract(system: string): string;
  /** The page body for one completion (and, when `answersStreams`, one stream). */
  page(system: string, messages: LLMMessage[]): string;
  /** Whether streamed page calls are answered by `page` too; left unmocked when absent. */
  readonly answersStreams?: boolean;
}

/**
 * Install the double's spies in a fixed order: tool call, completion, then
 * stream (only when asked), the embedding refresh and console output.
 * @param answers - The caller's answer functions, which also keep its call log.
 */
export function installProviderDouble(answers: DoubleAnswers): void {
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(async (system) => answers.extract(system));
  const page = async (system: string, messages: LLMMessage[]): Promise<string> => answers.page(system, messages);
  vi.spyOn(AnthropicProvider.prototype, "complete").mockImplementation(page);
  if (answers.answersStreams === true) vi.spyOn(AnthropicProvider.prototype, "stream").mockImplementation(page);
  vi.spyOn(embeddings, "updateEmbeddingsLockedCoreFrom").mockResolvedValue({ embedded: [], eligible: [], pruned: [] });
  vi.spyOn(console, "log").mockImplementation(() => {});
}

/** A method spied by {@link installProviderDouble} (or another `vi.spyOn`), typed as its mock; `bun:test` has no `vi.mocked`. */
export function mocked<T extends (...args: never[]) => unknown>(method: T): Mock<T> {
  return method as unknown as Mock<T>;
}
