/**
 * Atlara LLM provider implementation.
 *
 * Atlara is a local-first, OpenAI-compatible API: the Atlara desktop app runs
 * open models on your own computer, and the same API serves them in the cloud.
 * Embeddings are not wired up for this provider in llmwiki, so `embed()` fails
 * closed.
 */

import { OpenAIProvider } from "./openai.js";
import { ATLARA_BASE_URL } from "../utils/constants.js";

/** Atlara-backed LLM provider using the OpenAI-compatible endpoint. */
export class AtlaraProvider extends OpenAIProvider {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: ATLARA_BASE_URL, apiKey });
  }

  /** Embeddings are not wired up for Atlara in llmwiki; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Atlara provider does not support embeddings in llmwiki yet.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Atlara batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
