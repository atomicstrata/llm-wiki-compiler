/**
 * Kunavo uses the OpenAI chat protocol with independent credentials and a
 * fixed origin. Share the existing chat, streaming and tool-call paths, but
 * keep this chat-only route separate from the wiki's embedding backend.
 */
import { OpenAIProvider } from "./openai.js";
import { KUNAVO_BASE_URL } from "../utils/constants.js";

/**
 * The OpenAI SDK merges OPENAI_CUSTOM_HEADERS even for a custom base URL.
 * Its public defaultHeaders option accepts null to omit a header. Restore
 * the required protocol headers in case the ambient values override them.
 */
function gatewayHeaders(key: string): Record<string, string | null> {
  const names = (process.env.OPENAI_CUSTOM_HEADERS ?? "")
    .split("\n")
    .filter((line) => line.includes(":"))
    .map((line) => line.slice(0, line.indexOf(":")).trim().toLowerCase())
    .filter(Boolean);
  return {
    ...Object.fromEntries(names.map((name) => [name, null])),
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
    accept: "application/json",
  };
}

const EMBEDDINGS_MESSAGE =
  "Kunavo embeddings are unavailable in llmwiki. " +
  "Set LLMWIKI_EMBEDDINGS=off or configure LLMWIKI_EMBEDDING_PROVIDER.";

/** An explicitly selected Kunavo chat client with no OpenAI key fallback. */
export class KunavoProvider extends OpenAIProvider {
  /** Reject empty input before the SDK has a chance to read environment defaults. */
  constructor(model: string, apiKey: string | undefined) {
    const key = apiKey?.trim();
    if (!key) throw new Error("Kunavo requires KUNAVO_API_KEY.");
    super(model, {
      baseURL: KUNAVO_BASE_URL,
      apiKey: key,
      chatDefaults: {
        adminAPIKey: null,
        organization: null,
        project: null,
        webhookSecret: null,
        defaultHeaders: gatewayHeaders(key),
        fetchOptions: { redirect: "error" },
      },
    });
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
