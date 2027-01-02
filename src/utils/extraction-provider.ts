/**
 * Opt-in concept-extraction endpoint, independent of the writing provider.
 *
 * Extraction may run on a dedicated OpenAI-compatible server, for example a
 * small local model. Model, endpoint and credential must all be named, so
 * selecting that server can never forward the writing provider's key to it and
 * a half-configured route fails closed instead of falling back silently.
 */
import { OpenAIProvider } from "../providers/openai.js";
import { OpenAIRequestConfigError } from "../providers/openai-request.js";
import { baseURLAdvice } from "../providers/endpoint-redirects.js";
import { getProvider, getActiveProviderName, resolveActiveModelId, type LLMProvider } from "./provider.js";

const SETTINGS = ["LLMWIKI_EXTRACTION_MODEL", "LLMWIKI_EXTRACTION_BASE_URL", "LLMWIKI_EXTRACTION_API_KEY"] as const;

/** A complete, independently authenticated extraction destination. */
interface ExtractionConfig {
  model: string;
  baseURL: string;
  apiKey: string;
}

/**
 * Resolve the all-or-nothing route. Returns undefined when no setting is
 * present, and throws when only some are, without using any global credential.
 */
export function readExtractionConfig(): ExtractionConfig | undefined {
  const values = SETTINGS.map((name) => process.env[name]?.trim());
  if (values.every((value) => !value)) return undefined;
  const missing = SETTINGS.filter((_, index) => !values[index]);
  if (missing.length > 0) {
    throw new OpenAIRequestConfigError(`Dedicated extraction requires ${missing.join(", ")}. Set all three LLMWIKI_EXTRACTION_* settings.`);
  }
  const [model, baseURL, apiKey] = values as string[];
  validateEndpoint(baseURL);
  return { model, baseURL, apiKey };
}

/** Reject unsupported protocols and userinfo without printing a possibly secret URL. */
function validateEndpoint(endpoint: string): void {
  try {
    const url = new URL(endpoint);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return;
  } catch { /* Report the setting, never its value. */ }
  throw new OpenAIRequestConfigError("LLMWIKI_EXTRACTION_BASE_URL must be an HTTP(S) URL without embedded credentials.");
}

/** The dedicated schema-mode extractor, or the ordinary provider when no route is set. */
export function getExtractionProvider(): LLMProvider {
  const config = readExtractionConfig();
  if (!config) return getProvider();
  return new OpenAIProvider(config.model, {
    baseURL: config.baseURL, apiKey: config.apiKey, toolMode: "json_schema", isolateCredentials: true,
    redirectAdvice: baseURLAdvice("LLMWIKI_EXTRACTION_BASE_URL"),
  });
}

/** Non-credential identity for hashing reusable extraction metadata. */
export function extractionProviderIdentity(): string[] {
  const config = readExtractionConfig();
  if (config) return ["openai", config.model, config.baseURL, "json_schema"];
  return [getActiveProviderName(), resolveActiveModelId()];
}
