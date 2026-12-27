/**
 * Straitly LLM provider implementation.
 *
 * Straitly is a hosted AI gateway with an OpenAI-compatible chat completions
 * endpoint. Embeddings are not wired up for this provider in llmwiki, so
 * `embed()` fails closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { STRAITLY_BASE_URL } from "../utils/constants.js";

/** Straitly-backed LLM provider using the OpenAI-compatible endpoint. */
export class StraitlyProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: STRAITLY_BASE_URL, apiKey });
  }

  /** Embeddings are not wired up for Straitly in llmwiki; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Straitly provider does not support embeddings in llmwiki yet.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Straitly batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
