/**
 * Sidehop LLM provider implementation.
 *
 * Sidehop is an OpenAI-compatible API for open and uncensored models; model ids
 * are bare. It has no embeddings endpoint, so `embed()` fails closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { SIDEHOP_BASE_URL } from "../utils/constants.js";

/** Sidehop-backed LLM provider using the OpenAI-compatible endpoint. */
export class SidehopProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: SIDEHOP_BASE_URL, apiKey });
  }

  /** Sidehop exposes no embeddings endpoint; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Sidehop provider does not support embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Sidehop batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
