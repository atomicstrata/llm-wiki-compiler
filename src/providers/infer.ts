/**
 * Infer LLM provider implementation.
 *
 * Infer by Flow7 is an OpenAI-compatible API; model ids name a model and a
 * route, `infer/<model>:<route>`. llmwiki uses it for chat and tool calls only,
 * so `embed()` fails closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { INFER_BASE_URL } from "../utils/constants.js";

/** Infer-backed LLM provider using the OpenAI-compatible endpoint. */
export class InferProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: INFER_BASE_URL, apiKey });
  }

  /** Infer embeddings are not wired up in llmwiki; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Infer provider does not support embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Infer batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
