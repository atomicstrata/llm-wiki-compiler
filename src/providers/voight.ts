/**
 * Voight LLM provider implementation.
 *
 * Voight is an OpenAI-compatible gateway; model ids are `vendor/model`. It has
 * no embeddings endpoint, so `embed()` fails closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { VOIGHT_BASE_URL } from "../utils/constants.js";

/** Voight-backed LLM provider using the OpenAI-compatible endpoint. */
export class VoightProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: VOIGHT_BASE_URL, apiKey });
  }

  /** Voight exposes no embeddings endpoint; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Voight provider does not support embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Voight batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
