/**
 * Hopscotch LLM provider implementation.
 *
 * Hopscotch is an OpenAI-compatible LLM router; model ids are pinned
 * `provider/model`. This provider handles chat only, so `embed()` fails closed;
 * Hopscotch embeddings go through the `openai` embedding provider instead.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { HOPSCOTCH_BASE_URL } from "../utils/constants.js";

/** Hopscotch-backed LLM provider using the OpenAI-compatible endpoint. */
export class HopscotchProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: HOPSCOTCH_BASE_URL, apiKey });
  }

  /** Embeddings are routed by LLMWIKI_EMBEDDING_PROVIDER; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Hopscotch provider does not route embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Batch embeddings fail closed for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
