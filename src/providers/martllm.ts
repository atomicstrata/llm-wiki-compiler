/**
 * MartLLM LLM provider implementation.
 *
 * MartLLM is an OpenAI-compatible model API; model ids are `maker/model`.
 * llmwiki uses it for chat and tool calls only, so `embed()` fails closed.
 */

import { OpenAIProvider } from "./openai.js";
import { MARTLLM_BASE_URL } from "../utils/constants.js";

/** MartLLM-backed LLM provider using the OpenAI-compatible endpoint. */
export class MartLLMProvider extends OpenAIProvider {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: MARTLLM_BASE_URL, apiKey });
  }

  /** MartLLM embeddings are not wired in llmwiki; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "MartLLM provider does not support embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** MartLLM batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
