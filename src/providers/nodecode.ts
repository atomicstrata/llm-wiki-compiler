/**
 * Nodecode LLM provider implementation.
 *
 * Nodecode exposes an OpenAI-compatible chat completions API serving
 * `nodecode-cyber-v1`; Nodecode states that it keeps no prompts or responses. The API does not
 * expose an embeddings endpoint, so `embed()` and `embedBatch()` fail closed.
 */

import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { NODECODE_BASE_URL } from "../utils/constants.js";

/** Nodecode-backed LLM provider using the OpenAI-compatible chat endpoint. */
export class NodecodeProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: NODECODE_BASE_URL, apiKey });
  }

  /** Nodecode exposes no embeddings endpoint; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Nodecode provider does not support embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Nodecode batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
