/**
 * Hopscotch LLM provider implementation.
 *
 * Hopscotch is an OpenAI-compatible LLM router; model ids are pinned
 * `provider/model`. It has no embeddings endpoint, so `embed()` fails closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { HOPSCOTCH_BASE_URL } from "../utils/constants.js";

/** Hopscotch-backed LLM provider using the OpenAI-compatible endpoint. */
export class HopscotchProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: HOPSCOTCH_BASE_URL, apiKey });
  }

  /** Hopscotch exposes no embeddings endpoint; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Hopscotch provider does not support embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Hopscotch batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
