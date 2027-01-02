/**
 * Shared base for every endpoint that speaks the OpenAI protocol but is not the
 * user's own `openai` provider: hosted gateways and the Ollama server.
 *
 * The OpenAI SDK reads `OPENAI_CUSTOM_HEADERS`, `OPENAI_ADMIN_KEY`,
 * `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID` from the environment, and a custom
 * `Authorization` header there replaces the client's key. Those settings are
 * meant for OpenAI, so this class always isolates credentials. Extend it, not
 * {@link OpenAIProvider}, when adding such a provider.
 */

import { OpenAIProvider } from "./openai.js";

/** What a gateway may configure. Credential isolation is deliberately not an option. */
export interface GatewayOptions {
  baseURL: string;
  apiKey: string;
  embeddingModel?: string;
  embeddingsBaseURL?: string;
  /** What to do when `baseURL` redirects. Leave it out for a URL the user cannot set. */
  redirectAdvice?: string;
  /** The same for `embeddingsBaseURL`. */
  embeddingsRedirectAdvice?: string;
  timeoutMs?: number;
}

/**
 * Refuse a blank endpoint or key: the parent would replace a missing one with
 * OpenAI's endpoint or `OPENAI_API_KEY`.
 */
function requireExplicit(options: GatewayOptions): GatewayOptions {
  for (const name of ["baseURL", "apiKey"] as const) {
    if (!options[name].trim()) throw new Error(`OpenAI-compatible provider requires a non-blank ${name}.`);
  }
  return options;
}

/** An OpenAI-compatible provider that sends only the credential it was given. */
export class OpenAICompatibleGateway extends OpenAIProvider {
  constructor(model: string, options: GatewayOptions) {
    super(model, { ...requireExplicit(options), isolateCredentials: true });
  }
}
