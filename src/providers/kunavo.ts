/**
 * Kunavo uses the OpenAI chat protocol with independent credentials and a
 * fixed origin. Share the existing chat, streaming and tool-call paths, but
 * keep this chat-only route separate from the wiki's embedding backend.
 */
import { OpenAICompatibleGateway } from "./openai-compatible-gateway.js";
import { KUNAVO_BASE_URL } from "../utils/constants.js";

const EMBEDDINGS_MESSAGE =
  "Kunavo embeddings are unavailable in llmwiki. " +
  "Set LLMWIKI_EMBEDDINGS=off or configure LLMWIKI_EMBEDDING_PROVIDER.";

/** An explicitly selected Kunavo chat client with no OpenAI key fallback. */
export class KunavoProvider extends OpenAICompatibleGateway {
  /** Reject empty input before the SDK has a chance to read environment defaults. */
  constructor(model: string, apiKey: string | undefined) {
    const key = apiKey?.trim();
    if (!key) throw new Error("Kunavo requires KUNAVO_API_KEY.");
    super(model, { baseURL: KUNAVO_BASE_URL, apiKey: key });
  }

  /** Refuse unsupported requests before the inherited embeddings client can send them. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(EMBEDDINGS_MESSAGE);
  }

  /** Batch requests have the same restriction as single inputs. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    throw new Error(EMBEDDINGS_MESSAGE);
  }
}
