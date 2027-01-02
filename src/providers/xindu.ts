/**
 * Xindu shares the OpenAI-compatible chat, streaming and tool-call transport.
 * Keep embedding traffic on a separately configured backend so the chat key
 * and wiki text never reach an implicit embeddings endpoint.
 */
import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { XINDU_BASE_URL } from "../utils/constants.js";

const EMBEDDING_ERROR =
  "Xindu does not support embeddings in llmwiki. Configure LLMWIKI_EMBEDDING_PROVIDER " +
  "or set LLMWIKI_EMBEDDINGS=off for compile.";

/** Chat client for Xindu's fixed API origin. */
export class XinduProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string) {
    super(model, { baseURL: XINDU_BASE_URL, apiKey });
  }

  /** Never use the chat client for a search vector. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(EMBEDDING_ERROR);
  }

  /** Apply the same boundary to document batches. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    throw new Error(EMBEDDING_ERROR);
  }
}
