/**
 * WorldRouter LLM provider implementation.
 *
 * WorldRouter is a multi-model gateway (Claude, GPT, DeepSeek, GLM and others)
 * with an OpenAI-compatible chat completions endpoint. Embeddings are not wired
 * up for this provider in llmwiki, so `embed()` fails closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { WORLDROUTER_BASE_URL } from "../utils/constants.js";

/** WorldRouter-backed LLM provider using the OpenAI-compatible endpoint. */
export class WorldRouterProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: WORLDROUTER_BASE_URL, apiKey });
  }

  /** Embeddings are not wired up for WorldRouter in llmwiki; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "WorldRouter provider does not support embeddings in llmwiki yet.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** WorldRouter batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
