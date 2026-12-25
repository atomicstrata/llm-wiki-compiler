/**
 * TrustedRouter LLM provider implementation.
 *
 * TrustedRouter is an OpenAI-compatible LLM router; model ids are `vendor/model`.
 * Embeddings are not wired up for this provider in llmwiki, so `embed()` fails
 * closed.
 */

import { OpenAIProvider } from "./openai.js";
import { TRUSTEDROUTER_BASE_URL } from "../utils/constants.js";

/** TrustedRouter-backed LLM provider using the OpenAI-compatible endpoint. */
export class TrustedRouterProvider extends OpenAIProvider {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: TRUSTEDROUTER_BASE_URL, apiKey, defaultHeaders: { "X-Title": "llmwiki" } });
  }

  /** Embeddings are not wired up for TrustedRouter in llmwiki; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "TrustedRouter provider does not support embeddings in llmwiki yet.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** TrustedRouter batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
