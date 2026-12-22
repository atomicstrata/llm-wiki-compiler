/**
 * AIGROW LLM provider implementation.
 *
 * AIGROW is a prepaid OpenAI-compatible API for Claude, GPT, Gemini and Grok
 * models; ids have no vendor prefix. It has no embeddings endpoint, so
 * `embed()` fails closed.
 */

import { OpenAIProvider } from "./openai.js";
import { AIGROW_BASE_URL } from "../utils/constants.js";

/** AIGROW-backed LLM provider using the OpenAI-compatible endpoint. */
export class AigrowProvider extends OpenAIProvider {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: AIGROW_BASE_URL, apiKey });
  }

  /** AIGROW exposes no embeddings endpoint; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "AIGROW provider does not support embeddings in llmwiki.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** AIGROW batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
