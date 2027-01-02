/**
 * LLM provider abstraction layer.
 *
 * Defines the LLMProvider interface and a factory function that reads
 * LLMWIKI_PROVIDER and LLMWIKI_MODEL env vars to instantiate the
 * appropriate backend.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { compilerModelScope, CompilerOperationError } from "../sdk/compiler-model-scope.js";
import {
  DEFAULT_PROVIDER,
  PROVIDER_MODELS,
  OLLAMA_DEFAULT_HOST,
  SUPPORTED_PROVIDER_INPUTS,
  normalizeProviderName,
} from "./constants.js";
import { AnthropicProvider } from "../providers/anthropic.js";
import { OpenAIProvider } from "../providers/openai.js";
import { ConverseProvider, resolveConverseModel, resolveConverseSettings } from "../providers/converse.js";
import { OllamaProvider } from "../providers/ollama.js";
import { MiniMaxProvider } from "../providers/minimax.js";
import { OrcaRouterProvider } from "../providers/orcarouter.js";
import { CopilotProvider } from "../providers/copilot.js";
import { ClaudeAgentProvider } from "../providers/claude-agent.js";
import { CodexAgentProvider } from "../providers/codex-agent.js";
import { OfflineProvider } from "../providers/offline.js";
import {
  AtlasCloudProvider,
  resolveAtlasCloudApiKeyFromEnv,
  resolveAtlasCloudBaseURLFromEnv,
} from "../providers/atlascloud.js";
import { RuncrateProvider } from "../providers/runcrate.js";
import { MorseProvider } from "../providers/morse.js";
import { NodecodeProvider } from "../providers/nodecode.js";
import { AtlaraProvider } from "../providers/atlara.js";
import { HopscotchProvider } from "../providers/hopscotch.js";
import { KunavoProvider } from "../providers/kunavo.js";
import { TrustedRouterProvider } from "../providers/trustedrouter.js";
import { StraitlyProvider } from "../providers/straitly.js";
import { SidehopProvider } from "../providers/sidehop.js";
import { warnDefaultModel } from "../providers/default-model-notice.js";
import {
  resolveAnthropicAuthFromEnv,
  resolveAnthropicBaseURLFromEnv,
  resolveAnthropicModelFromEnv,
} from "./claude-settings.js";

/** A single message in an LLM conversation. */
export interface LLMMessage {
  role: "user" | "assistant";
  content: string;
}

/** A tool definition in Anthropic-style format (used as the canonical shape). */
export interface LLMTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/** An image to send to a model that can read images. */
export interface LLMImage {
  mediaType: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
  /** The file's bytes in base64. */
  data: string;
}

/** Embedding input purpose for providers that tune document/query vectors. */
export type EmbeddingInputType = "document" | "query";

/** Provider-agnostic interface for LLM backends. */
export interface LLMProvider {
  complete(system: string, messages: LLMMessage[], maxTokens: number): Promise<string>;
  stream(
    system: string,
    messages: LLMMessage[],
    maxTokens: number,
    onToken?: (text: string) => void,
  ): Promise<string>;
  toolCall(
    system: string,
    messages: LLMMessage[],
    tools: LLMTool[],
    maxTokens: number,
  ): Promise<string>;
  /** Answer `prompt` about an image. Absent when the provider cannot send images. */
  describeImage?(prompt: string, image: LLMImage, maxTokens: number): Promise<string>;
  /** Return a single embedding vector for the given text. */
  embed(text: string, inputType?: EmbeddingInputType): Promise<number[]>;
  /** Embed multiple texts in a single provider-native request (optional). */
  embedBatch?(texts: string[], inputType?: EmbeddingInputType): Promise<number[][]>;
}

/**
 * Implementation names `buildProvider` can construct, DERIVED from the accepted
 * inputs rather than written out again.
 *
 * The two used to be separate hand-maintained lists, which is a guard that
 * rejects what the factory can build as soon as someone updates one and not the
 * other. Deriving means a new provider is added in exactly one place.
 */
const SUPPORTED_PROVIDERS: ReadonlySet<string> = new Set(
  SUPPORTED_PROVIDER_INPUTS.map(normalizeProviderName),
);

/** A gateway that needs nothing but a model and its own API key. */
interface KeyedGateway {
  /** The gateway's name in messages. */
  label: string;
  /** The environment variable that holds its key. */
  keyVar: string;
  Provider: new (model: string, apiKey: string) => LLMProvider;
}

/** Every such gateway by provider name. The keys must also be in `provider-guard.ts`. */
const KEYED_GATEWAYS = {
  runcrate: { label: "Runcrate", keyVar: "RUNCRATE_API_KEY", Provider: RuncrateProvider },
  morse: { label: "Morse", keyVar: "MORSE_API_KEY", Provider: MorseProvider },
  nodecode: { label: "Nodecode", keyVar: "NODECODE_API_KEY", Provider: NodecodeProvider },
  atlara: { label: "Atlara", keyVar: "ATLARA_API_KEY", Provider: AtlaraProvider },
  hopscotch: { label: "Hopscotch", keyVar: "HOPSCOTCH_API_KEY", Provider: HopscotchProvider },
  trustedrouter: { label: "TrustedRouter", keyVar: "TRUSTEDROUTER_API_KEY", Provider: TrustedRouterProvider },
  straitly: { label: "Straitly", keyVar: "STRAITLY_API_KEY", Provider: StraitlyProvider },
  sidehop: { label: "Sidehop", keyVar: "SIDEHOP_API_KEY", Provider: SidehopProvider },
} satisfies Record<string, KeyedGateway>;

function isKeyedGateway(providerName: string): providerName is keyof typeof KEYED_GATEWAYS {
  return Object.hasOwn(KEYED_GATEWAYS, providerName);
}

/** Build a gateway's chat client with the same nonblank-key rule as the guard. */
function buildKeyedGateway(providerName: keyof typeof KEYED_GATEWAYS): LLMProvider {
  const { label, keyVar, Provider } = KEYED_GATEWAYS[providerName];
  const apiKey = readOptionalEnv(keyVar);
  if (!apiKey) {
    throw new Error(`${label} provider requires ${keyVar} environment variable.\n  Set it with: export ${keyVar}=your_key`);
  }
  if (providerName === "morse" || providerName === "nodecode") warnDefaultModel(providerName);
  return new Provider(getModelForProvider(providerName), apiKey);
}

/**
 * Construct the provider named `providerName`, independent of which provider is
 * "active". Shared by {@link getProvider} for chat and by the embedding-provider
 * factory, so the two can never drift in how a given backend is built.
 *
 * Direct process.env access is acceptable here as this is a system boundary.
 */
export function buildProvider(providerName: string): LLMProvider {
  const scope = compilerModelScope();
  if (scope) return scope.refuse(new CompilerOperationError("ambient_provider_blocked"));
  if (isKeyedGateway(providerName)) return buildKeyedGateway(providerName);
  switch (providerName) {
    case "offline": return new OfflineProvider();
    case "converse": return new ConverseProvider(resolveConverseSettings());
    case "anthropic":
      return getAnthropicProvider();
    case "claude-agent":
      return getClaudeAgentProvider();
    case "codex-agent":
      return new CodexAgentProvider(readOptionalEnv("LLMWIKI_MODEL"));
    case "openai":
      return new OpenAIProvider(getModelForProvider("openai"), {
        baseURL: readOptionalEnv("OPENAI_BASE_URL"),
        embeddingsBaseURL: readOptionalEnv("OPENAI_EMBEDDINGS_BASE_URL"),
        embeddingsApiKey: readOptionalEnv("OPENAI_EMBEDDINGS_API_KEY"),
        embeddingModel: readOptionalEnv("LLMWIKI_EMBEDDING_MODEL"),
      });
    case "ollama":
      return new OllamaProvider(getModelForProvider("ollama"), {
        baseURL: readOptionalEnv("OLLAMA_HOST") ?? OLLAMA_DEFAULT_HOST,
        embeddingsBaseURL: readOptionalEnv("OLLAMA_EMBEDDINGS_HOST"),
        embeddingModel: readOptionalEnv("LLMWIKI_EMBEDDING_MODEL"),
      });
    case "minimax":
      return getMiniMaxProvider();
    case "orcarouter":
      return getOrcaRouterProvider();
    case "copilot":
      return getCopilotProvider();
    case "atlascloud":
      return getAtlasCloudProvider();
    case "kunavo":
      return new KunavoProvider(getModelForProvider("kunavo"), process.env.KUNAVO_API_KEY);
    default:
      throw new Error(`Unhandled provider: ${providerName}`);
  }
}

/**
 * Factory returning the provider for CHAT and tool calls, from LLMWIKI_PROVIDER
 * (default "anthropic") and LLMWIKI_MODEL. Embedding callers use
 * `getEmbeddingProvider` from `./embedding-provider.js` instead.
 */
export function getProvider(): LLMProvider {
  const scope = compilerModelScope();
  if (scope) return scope.refuse(new CompilerOperationError("ambient_provider_blocked"));
  return providerOverride.getStore()?.provider ?? buildProvider(getProviderName());
}

/** A provider bound to one async call tree instead of the process environment. */
export interface ProviderOverride {
  /** The provider every chat, tool and embedding call in the scope uses. */
  provider: LLMProvider;
  /**
   * The provider name reported for the scope. Identity travels with the
   * provider: a draft generated under an override must never be stamped with
   * whatever `LLMWIKI_PROVIDER` happens to name in the environment.
   */
  providerName: string;
  /** The model id stamped into page provenance for the scope. */
  modelId: string;
}

/**
 * The override for the current async call tree, if any. `AsyncLocalStorage`
 * for the same reason as the run system policy: two hosts in one process may
 * run different models at once, and a module variable would leak between them.
 */
const providerOverride = new AsyncLocalStorage<ProviderOverride>();

/** A portable host already supplies model authority for this call tree. */
export function hasProviderOverride(): boolean {
  return providerOverride.getStore() !== undefined;
}

/**
 * Run `fn` with `override` answering every model call it makes.
 *
 * This exists for a host that configures its model itself (the portable host's
 * deterministic fixture) and must not depend on `LLMWIKI_PROVIDER` or any
 * credential in the environment. Outside such a scope nothing changes.
 */
export function runWithProviderOverride<T>(override: ProviderOverride, fn: () => T): T {
  return providerOverride.run(override, fn);
}

function readOptionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

/** The provider names with a default model: every accepted name but the aliases and Converse. */
type ProviderWithDefaultModel = Exclude<(typeof SUPPORTED_PROVIDER_INPUTS)[number], "atlas-cloud" | "atlas" | "converse">;

function getModelForProvider(providerName: ProviderWithDefaultModel): string {
  return process.env.LLMWIKI_MODEL ?? PROVIDER_MODELS[providerName];
}

function getMiniMaxProvider(): MiniMaxProvider {
  const apiKey = process.env.MINIMAX_API_KEY;
  if (!apiKey) {
    throw new Error(
      "MiniMax provider requires MINIMAX_API_KEY environment variable.\n" +
      '  Set it with: export MINIMAX_API_KEY=your_key',
    );
  }
  return new MiniMaxProvider(getModelForProvider("minimax"), apiKey);
}

/** Build the gateway client with the same nonblank-key rule as the guard. */
function getOrcaRouterProvider(): OrcaRouterProvider {
  const apiKey = readOptionalEnv("ORCAROUTER_API_KEY");
  if (!apiKey) {
    throw new Error(
      "OrcaRouter provider requires ORCAROUTER_API_KEY environment variable.\n" +
      '  Set it with: export ORCAROUTER_API_KEY=your_key',
    );
  }
  return new OrcaRouterProvider(getModelForProvider("orcarouter"), apiKey, readOptionalEnv("LLMWIKI_EMBEDDING_MODEL"));
}

function getCopilotProvider(): CopilotProvider {
  const apiKey = process.env.GITHUB_TOKEN;
  if (!apiKey) {
    throw new Error(
      "GitHub Copilot provider requires GITHUB_TOKEN environment variable.\n" +
      "  Run: gh auth refresh --scopes copilot\n" +
      "  Then set it with: export GITHUB_TOKEN=$(gh auth token)\n" +
      "  The token must belong to a GitHub account with an active Copilot subscription.",
    );
  }
  return new CopilotProvider(getModelForProvider("copilot"), apiKey);
}

function getAtlasCloudProvider(): AtlasCloudProvider {
  const apiKey = resolveAtlasCloudApiKeyFromEnv();
  if (!apiKey) {
    throw new Error(
      "Atlas Cloud provider requires ATLASCLOUD_API_KEY or ATLAS_CLOUD_API_KEY environment variable.\n" +
      "  Set one with: export ATLASCLOUD_API_KEY=your_key",
    );
  }
  return new AtlasCloudProvider(
    getModelForProvider("atlascloud"),
    apiKey,
    resolveAtlasCloudBaseURLFromEnv(),
  );
}

function getAnthropicProvider(): AnthropicProvider {
  const model = resolveAnthropicModelFromEnv() ?? PROVIDER_MODELS.anthropic;
  const baseURL = resolveAnthropicBaseURLFromEnv();
  const auth = resolveAnthropicAuthFromEnv();

  return new AnthropicProvider(model, {
    baseURL,
    ...auth,
  });
}

/**
 * Build the Claude Agent SDK provider. Auth is handled by the local Claude Code
 * login, so no API key is read here; LLMWIKI_MODEL (or the Claude settings
 * model) still overrides the default model.
 */
function getClaudeAgentProvider(): ClaudeAgentProvider {
  const model = resolveAnthropicModelFromEnv() ?? PROVIDER_MODELS["claude-agent"];
  return new ClaudeAgentProvider(model);
}

function getProviderName(): string {
  const providerName = normalizeProviderName(process.env.LLMWIKI_PROVIDER ?? DEFAULT_PROVIDER);
  if (!SUPPORTED_PROVIDERS.has(providerName)) {
    throw new Error(
      `Unknown provider "${providerName}". Supported: ${SUPPORTED_PROVIDER_INPUTS.join(", ")}`,
    );
  }
  return providerName;
}

/** Expose the resolved provider name for callers that need model lookup. */
export function getActiveProviderName(): string {
  const host = compilerModelScope()?.models.chat;
  if (host) return host.provider;
  return providerOverride.getStore()?.providerName ?? getProviderName();
}

/**
 * Resolve the model id the compile pipeline would call, without
 * instantiating a provider (which can require API credentials).
 *
 * Used by the export provenance stamp so a downstream auditor can tie a
 * compiled page back to the exact model that produced it. Mirrors the
 * per-provider model resolution in {@link getProvider} so the reported id
 * matches what an actual compile call would use.
 */
export function resolveActiveModelId(): string {
  const host = compilerModelScope()?.models.chat;
  if (host) return host.model;
  const scoped = providerOverride.getStore();
  if (scoped) return scoped.modelId;
  const providerName = getProviderName();
  if (providerName === "converse") return resolveConverseModel();
  if (providerName === "offline") return PROVIDER_MODELS.offline;
  if (providerName === "anthropic") {
    return resolveAnthropicModelFromEnv() ?? PROVIDER_MODELS.anthropic;
  }
  if (providerName === "claude-agent") {
    return resolveAnthropicModelFromEnv() ?? PROVIDER_MODELS["claude-agent"];
  }
  if (providerName === "codex-agent") {
    return readOptionalEnv("LLMWIKI_MODEL") ?? PROVIDER_MODELS["codex-agent"];
  }
  return getModelForProvider(providerName as ProviderWithDefaultModel);
}
