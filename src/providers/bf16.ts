/**
 * BF16 LLM provider implementation.
 *
 * bf16.ai exposes an OpenAI-compatible chat completions API at
 * `https://api.bf16.ai/v1` serving uncensored open-weight models and smart
 * routers. It has no embeddings endpoint, so `embed()` and `embedBatch()` fail
 * closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { BF16_BASE_URL } from "../utils/constants.js";

/** BF16-backed LLM provider using the OpenAI-compatible endpoint. */
export class Bf16Provider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: BF16_BASE_URL, apiKey });
  }

  /** bf16.ai exposes no embeddings endpoint; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "BF16 provider does not support embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** BF16 batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
