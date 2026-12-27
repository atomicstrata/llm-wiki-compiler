/**
 * Atlara LLM provider implementation.
 *
 * Sends chat, prompts, and source excerpts to Atlara's hosted OpenAI-compatible
 * endpoint. This integration does not connect to the Atlara desktop app or run
 * a model locally.
 * Embeddings are not wired up for this provider in llmwiki, so `embed()` fails
 * closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { ATLARA_BASE_URL } from "../utils/constants.js";

/** Atlara-backed LLM provider using the OpenAI-compatible endpoint. */
export class AtlaraProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: ATLARA_BASE_URL, apiKey });
  }

  /** Embeddings are not wired up for Atlara in llmwiki; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Atlara provider does not support embeddings in llmwiki yet.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Atlara batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
