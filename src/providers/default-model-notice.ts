/**
 * Notice printed when a gateway's built-in default model is about to be used.
 *
 * Some defaults are modified models that a user would not expect from naming
 * the provider alone. Changing them silently would change output, recipient and
 * cost, so the model stays and the user is told what it is when the provider is
 * built, before any request goes to it.
 */

import * as output from "../utils/output.js";
import { PROVIDER_MODELS } from "../utils/constants.js";

/** What each default is, in terms of the provider's own published description. */
const DEFAULT_MODEL_NATURE = {
  morse: "an uncensored variant that Morse's catalogue lists with a single provider",
  nodecode: "which Nodecode describes as an abliterated version of DeepSeek V4.1 Flash, modified to refuse less",
  bf16: "which bf16.ai describes as an uncensored variant of DeepSeek V4.1 Flash 1214 modified for far fewer refusals",
} as const;

/** Providers already warned about, so a per-call provider build stays quiet. */
const warnedProviders = new Set<string>();

/**
 * Warn once per process when `LLMWIKI_MODEL` is unset for `providerName`.
 * A quiet call prints nothing and is not counted as having warned.
 */
export function warnDefaultModel(providerName: keyof typeof DEFAULT_MODEL_NATURE): void {
  if (process.env.LLMWIKI_MODEL !== undefined) return;
  if (output.isQuiet() || warnedProviders.has(providerName)) return;
  warnedProviders.add(providerName);
  output.status(
    "!",
    output.warn(
      `No model set for ${providerName}; using the default ${PROVIDER_MODELS[providerName]}, ` +
      `${DEFAULT_MODEL_NATURE[providerName]}. ` +
      "Set LLMWIKI_MODEL to choose a model explicitly; a future release will require it.",
    ),
  );
}

/** Test-only hook: forget which providers were warned about. */
export function resetDefaultModelWarnings(): void {
  warnedProviders.clear();
}
