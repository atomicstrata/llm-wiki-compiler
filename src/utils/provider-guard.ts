/**
 * Single provider-credential guard shared by every entry point that
 * needs an LLM call (CLI compile/query/watch, MCP tools, the upcoming
 * `quickstart` command).
 *
 * The guard throws on failure instead of calling `process.exit(1)`,
 * which lets every caller decide how to surface the failure:
 *
 *  - CLI verbs catch the throw and print the message + exit 1.
 *  - MCP tools let the throw propagate as a tool error.
 *  - `quickstart` catches the throw and translates it into the
 *    `compile.error = { code: "provider_unavailable", ... }` shape
 *    documented in the next-quickstart implementation plan.
 *
 * Error messages mirror the rich CLI form (with `Set it with: export X=...`
 * hints) so the user always sees actionable guidance no matter which
 * surface fired the guard.
 */

import {
  ATLASCLOUD_API_KEY_ENV_VARS,
  DEFAULT_PROVIDER,
  SUPPORTED_PROVIDER_INPUTS,
  normalizeProviderName,
} from "./constants.js";
import { resolveAnthropicAuthFromEnv } from "./claude-settings.js";
import {
  findEmbeddingProviderProblem,
  isEmbeddingProviderExplicit,
} from "./embedding-provider.js";
import { embeddingsDisabled } from "./embeddings-config.js";
import { readExtractionConfig } from "./extraction-provider.js";
import { resolveConverseSettings } from "../providers/converse.js";
import { compilerModelScope, CompilerOperationError } from "../sdk/compiler-model-scope.js";

/** Thrown when the active provider has no usable credentials. */
export class ProviderUnavailableError extends Error {
  readonly code = "provider_unavailable" as const;
  constructor(readonly provider: string, readonly missing: string[], message: string) {
    super(message);
    this.name = "ProviderUnavailableError";
  }
}

/** Thrown when LLMWIKI_PROVIDER names an unsupported provider. */
export class UnknownProviderError extends Error {
  readonly code = "unknown_provider" as const;
  constructor(readonly provider: string, readonly supported: string[], message: string) {
    super(message);
    this.name = "UnknownProviderError";
  }
}

/**
 * Map of provider name to the env var(s) that satisfy it. Null = no key needed.
 *
 * A LIST means any one of them satisfies the check, in the order a message
 * should name them.
 */
const PROVIDER_KEY_VARS: Record<string, string | readonly string[] | null> = {
  offline: null,
  anthropic: "ANTHROPIC_API_KEY",
  "claude-agent": null,
  "codex-agent": null,
  openai: "OPENAI_API_KEY",
  ollama: null,
  minimax: "MINIMAX_API_KEY",
  orcarouter: "ORCAROUTER_API_KEY",
  runcrate: "RUNCRATE_API_KEY",
  morse: "MORSE_API_KEY",
  nodecode: "NODECODE_API_KEY",
  atlara: "ATLARA_API_KEY",
  hopscotch: "HOPSCOTCH_API_KEY",
  straitly: "STRAITLY_API_KEY",
  trustedrouter: "TRUSTEDROUTER_API_KEY",
  kunavo: "KUNAVO_API_KEY",
  sidehop: "SIDEHOP_API_KEY",
  copilot: "GITHUB_TOKEN",
  atlascloud: ATLASCLOUD_API_KEY_ENV_VARS,
};

/** One-or-many credential names as a list, so the check has a single shape. */
function normalizeKeyVars(keyVars: string | readonly string[]): string[] {
  return typeof keyVars === "string" ? [keyVars] : [...keyVars];
}

/**
 * Throw if LLMWIKI_EMBEDDING_PROVIDER names a backend that cannot serve
 * embeddings, or one whose credential is missing (issue #154).
 *
 * No-op when the variable is unset — the default path keeps degrading to lexical
 * ranking on a missing embedding key, as documented.
 *
 * Runs HERE, at the door, rather than where the embedding provider is built.
 * That call site sits inside retrieval and inside the compile write pass, and a
 * throw there behaves differently on each surface: `query` exits 1, context
 * retrieval degrades, and compile swallows it, bumps the pending-embeddings
 * attempt counter, and quarantines the pages after five tries. One misspelled
 * variable is not worth three behaviours and silent data attrition.
 */
function ensureEmbeddingProviderAvailable(): void {
  const problem = findEmbeddingProviderProblem();
  if (!problem) return;
  if (problem.kind === "unknown") {
    throw new UnknownProviderError(problem.provider, problem.supported, problem.message);
  }
  throw new ProviderUnavailableError(problem.provider, problem.missing, problem.message);
}

/** Throw unless both chat and semantic-retrieval providers are available. */
export function ensureProviderAvailable(): void {
  ensureRequiredProvidersAvailable(true);
}

/**
 * Validate providers needed by compile, omitting embedding-only requirements
 * when either the caller or the environment disables embedding refreshes.
 * @param refreshEmbeddings - Whether the compile caller requested embeddings.
 */
export function ensureCompileProviderAvailable(refreshEmbeddings = true): void {
  // A partial dedicated-extraction route is a configuration error, not a reason to fall back.
  if (!compilerModelScope()) readExtractionConfig();
  ensureRequiredProvidersAvailable(refreshEmbeddings && !embeddingsDisabled());
}

/** Throw unless the chat provider is available, for an entry point that never embeds. */
export function ensureActiveChatProviderAvailable(): void {
  ensureRequiredProvidersAvailable(false);
}

/** Chat providers whose own embedding call always fails, so embeddings need a separate backend. */
const EMBEDDING_INCAPABLE_CHAT_PROVIDERS: readonly string[] = ["codex-agent", "converse", "runcrate", "morse", "nodecode", "atlara", "hopscotch", "straitly", "trustedrouter", "kunavo", "sidehop"];

/** Validate the provider capabilities required by one entry point. */
function ensureRequiredProvidersAvailable(requireEmbeddings: boolean): void {
  const scope = compilerModelScope();
  if (scope) return scope.refuse(new CompilerOperationError("operation_active"));
  if (requireEmbeddings) ensureEmbeddingProviderAvailable();
  const provider = normalizeProviderName(process.env.LLMWIKI_PROVIDER ?? DEFAULT_PROVIDER);

  if (requireEmbeddings && EMBEDDING_INCAPABLE_CHAT_PROVIDERS.includes(provider) && !isEmbeddingProviderExplicit()) {
    throw new ProviderUnavailableError(
      provider,
      ["LLMWIKI_EMBEDDING_PROVIDER"],
      `The "${provider}" provider cannot serve embeddings and never degrades silently.\n` +
        `  Set LLMWIKI_EMBEDDING_PROVIDER to an existing embedding backend such as "ollama" or "openai".`,
    );
  }

  ensureChatProviderAvailable(provider);
}

/**
 * Validate the active chat provider.
 * Anthropic accepts either ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN
 * through the Claude Code settings fallback chain.
 */
function ensureChatProviderAvailable(provider: string): void {
  if (provider === "converse") {
    resolveConverseSettings();
    return;
  }
  if (provider === "anthropic") {
    const auth = resolveAnthropicAuthFromEnv();
    if (!auth.apiKey && !auth.authToken) {
      throw new ProviderUnavailableError(
        "anthropic",
        ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
        `Anthropic credentials are required for the "anthropic" provider.\n` +
          `  Set one of: export ANTHROPIC_API_KEY=<your-key> OR export ANTHROPIC_AUTH_TOKEN=<your-token>`,
      );
    }
    return;
  }

  const keyVar = PROVIDER_KEY_VARS[provider];
  if (keyVar === undefined) {
    const supported = [...SUPPORTED_PROVIDER_INPUTS];
    throw new UnknownProviderError(
      provider,
      supported,
      `Unknown provider "${provider}".\n` + `  Supported: ${supported.join(", ")}`,
    );
  }

  if (!keyVar) return;

  const keyVars = normalizeKeyVars(keyVar);
  if (keyVars.some((name) => Boolean(process.env[name]?.trim()))) return;
  throw new ProviderUnavailableError(
    provider,
    keyVars,
    `${keyVars.join(" or ")} environment variable is required for the "${provider}" provider.\n` +
      `  Set one with: export ${keyVars[0]}=<your-key>`,
  );
}
