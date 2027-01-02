/**
 * Atlas Cloud LLM provider implementation.
 *
 * Atlas Cloud exposes an OpenAI-compatible chat completions API. Embeddings are
 * not wired until a compatible embedding model is verified for llmwiki.
 */

import { OpenAICompatibleGateway, type GatewayOptions } from "./openai-compatible-gateway.js";
import { baseURLAdvice } from "./endpoint-redirects.js";
import {
  ATLASCLOUD_API_KEY_ENV_VARS,
  ATLASCLOUD_BASE_URL,
  ATLASCLOUD_BASE_URL_ENV_VARS,
} from "../utils/constants.js";

/** The first of `names` that has a value, with that value. */
function readFirstEnv(names: readonly string[]): { name: string; value: string } | undefined {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return { name, value };
  }
  return undefined;
}

/** Resolve Atlas Cloud API key from the supported env-var aliases. */
export function resolveAtlasCloudApiKeyFromEnv(): string | undefined {
  return readFirstEnv(ATLASCLOUD_API_KEY_ENV_VARS)?.value;
}

/** The base URL, and how to correct it if it redirects, which depends on the variable that set it. */
type AtlasCloudEndpoint = Pick<GatewayOptions, "baseURL" | "redirectAdvice">;

/** Resolve the Atlas Cloud endpoint from env, or use the built-in one. */
export function resolveAtlasCloudEndpointFromEnv(): AtlasCloudEndpoint {
  const configured = readFirstEnv(ATLASCLOUD_BASE_URL_ENV_VARS);
  if (!configured) return { baseURL: ATLASCLOUD_BASE_URL };
  return { baseURL: configured.value, redirectAdvice: baseURLAdvice(configured.name) };
}

/** Atlas Cloud-backed LLM provider using the OpenAI-compatible endpoint. */
export class AtlasCloudProvider extends OpenAICompatibleGateway {
  constructor(model: string, apiKey: string, endpoint: AtlasCloudEndpoint = { baseURL: ATLASCLOUD_BASE_URL }) {
    super(model, { ...endpoint, apiKey });
  }

  /** Atlas Cloud embedding support is unverified; fail closed instead of inheriting OpenAI semantics. */
  override async embed(_text: string): Promise<number[]> {
    throw new Error(
      "Atlas Cloud provider does not support embeddings in llmwiki yet.\n" +
      "  For semantic search, route embeddings to another backend and keep this\n" +
      "  provider for chat: export LLMWIKI_EMBEDDING_PROVIDER=openai (or anthropic,\n" +
      "  claude-agent, ollama).",
    );
  }

  /** Atlas Cloud batch embeddings are unsupported for the same reason as single embeddings. */
  override async embedBatch(_texts: string[]): Promise<number[][]> {
    await this.embed("");
    return [];
  }
}
