/**
 * Shared LLM helper with provider abstraction.
 *
 * Provides callClaude() for backward compatibility — delegates to the
 * active LLMProvider while preserving retry logic with exponential backoff.
 * The provider is selected via LLMWIKI_PROVIDER env var (see provider.ts).
 */

import { RETRY_COUNT, RETRY_BASE_MS, RETRY_MULTIPLIER } from "./constants.js";
import { getProvider } from "./provider.js";
import { getExtractionProvider } from "./extraction-provider.js";
import type { LLMMessage, LLMTool } from "./provider.js";
import { note } from "./output.js";
import { assertRequestFits } from "./prompt-limit.js";
import { compilerModelScope, CompilerOperationError } from "../sdk/compiler-model-scope.js";
import type { CompilerAnswerProblem } from "../sdk/compiler-answer.js";
import type { CompilerChatPurpose } from "../sdk/compiler-operation-types.js";

const DEFAULT_COMPLETION_TOKENS = 4096;
const MAX_TOKENS_ENV = "LLMWIKI_MAX_TOKENS";

/** Explicit call limits win; otherwise validate the operator's default before any request. */
function resolveMaxTokens(explicit: number | undefined): number {
  if (explicit !== undefined) return explicit;
  const raw = process.env[MAX_TOKENS_ENV]?.trim();
  if (!raw) return DEFAULT_COMPLETION_TOKENS;
  const parsed = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${MAX_TOKENS_ENV} must be a positive safe integer written in decimal digits.`);
  }
  return parsed;
}

/** Sleep for a given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Matches 4xx status codes at the start of an error message, excluding 429
// (rate-limit), which is transient and worth retrying.
const NON_RETRIABLE_RE = /^4(?!29)\d\d\b/;

/** Return true for client errors that will never succeed on retry (e.g. 401, 403). */
function isNonRetriable(error: unknown): boolean {
  if ((error as { nonRetryable?: unknown })?.nonRetryable === true) return true;
  const msg = error instanceof Error ? error.message : String(error);
  return NON_RETRIABLE_RE.test(msg);
}

/**
 * Exponential backoff with equal jitter for retry attempt N.
 *
 * The base grows as RETRY_BASE_MS * RETRY_MULTIPLIER^attempt; the returned
 * delay is a random point in [base/2, base]. The jitter matters when many
 * compile-time calls run concurrently (high LLMWIKI_COMPILE_CONCURRENCY): a
 * deterministic delay would make all of them retry in lockstep after a shared
 * rate-limit hit, producing synchronized bursts that keep tripping the limiter.
 * @param attempt - Zero-based retry attempt number.
 * @returns Delay in milliseconds for this attempt.
 */
export function computeBackoffMs(attempt: number): number {
  const base = RETRY_BASE_MS * Math.pow(RETRY_MULTIPLIER, attempt);
  return Math.round(base / 2 + Math.random() * (base / 2));
}

interface CallClaudeOptions {
  purpose?: CompilerChatPurpose;
  system: string;
  messages: LLMMessage[];
  tools?: LLMTool[];
  maxTokens?: number;
  stream?: boolean;
  onToken?: (text: string) => void;
  /** Which try this is, when the caller asks again after an answer it cannot use. */
  attempt?: number;
  /** Gets the id of the answer in a compile in steps, for {@link rejectAnswers}; stays empty in any other. */
  answerIds?: string[];
}

/**
 * Call the active LLM provider with retry logic.
 * Supports streaming, tool-use, and basic completion modes.
 * Preserves the original callClaude interface for backward compatibility.
 */
export async function callClaude(options: CallClaudeOptions): Promise<string> {
  assertRequestFits(options, options.purpose ?? "chat");
  const scope = compilerModelScope();
  if (scope) {
    const { purpose, tools = [], stream } = options;
    if (purpose === undefined) return scope.refuse(new CompilerOperationError("unsupported_purpose"));
    if (stream || tools.length > 1) return scope.refuse(new CompilerOperationError("unsupported_call_kind"));
    return scope.complete({ purpose, system: options.system, messages: options.messages, ...(tools.length === 1 && { tool: tools[0] }) }, options);
  }
  return callAmbientProvider(options);
}

/**
 * Say that the answers with these `ids` cannot be used, and why. A compile in steps then
 * names them to its host and goes on with other work, so this throws; for any
 * other compile it does nothing, and the caller treats the answer as failed.
 */
export function rejectAnswers(ids: readonly string[], reason: CompilerAnswerProblem): void {
  compilerModelScope()?.rejectAnswers(ids, reason);
}

/** Only concept extraction may use the separately configured destination. */
function providerForPurpose(purpose: CompilerChatPurpose | undefined) {
  return purpose === "compile.extract-concepts" ? getExtractionProvider() : getProvider();
}

/** The usual provider and retry path for CLI and unscoped SDK calls. */
async function callAmbientProvider(options: CallClaudeOptions): Promise<string> {
  const { system, messages, tools, stream = false, onToken } = options;
  const maxTokens = resolveMaxTokens(options.maxTokens);
  const provider = providerForPurpose(options.purpose);

  for (let attempt = 0; attempt <= RETRY_COUNT; attempt++) {
    try {
      if (stream) {
        return await provider.stream(system, messages, maxTokens, onToken);
      }

      if (tools && tools.length > 0) {
        return await provider.toolCall(system, messages, tools, maxTokens);
      }

      return await provider.complete(system, messages, maxTokens);
    } catch (error) {
      if (attempt === RETRY_COUNT || isNonRetriable(error)) throw error;

      const delayMs = computeBackoffMs(attempt);
      const errMsg = error instanceof Error ? error.message : String(error);
      note(`⚠ API call failed (attempt ${attempt + 1}/${RETRY_COUNT + 1}): ${errMsg}`);
      note(`  Retrying in ${delayMs / 1000}s...`);
      await sleep(delayMs);
    }
  }

  throw new Error("Unreachable");
}
