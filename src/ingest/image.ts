/**
 * Image ingestion module using LLM vision capabilities.
 *
 * Reads a local image file, encodes it as base64, and asks the configured LLM
 * provider for a transcription and a description. The provider must implement
 * `describeImage` (Anthropic and every OpenAI-compatible provider do).
 *
 * Throws a clear error when the provider cannot send images or the model
 * refuses them, rather than falling back silently.
 */

import { readFile } from "fs/promises";
import path from "path";
import { compilerModelScope, CompilerOperationError } from "../sdk/compiler-model-scope.js";
import { IMAGE_DESCRIBE_MAX_TOKENS } from "../utils/constants.js";
import { getActiveProviderName, getProvider, hasProviderOverride, type LLMImage } from "../utils/provider.js";
import { ensureActiveChatProviderAvailable } from "../utils/provider-guard.js";
import { titleFromFilename, type IngestedSource } from "./shared.js";

const EXTENSION_TO_MIME: Record<string, LLMImage["mediaType"]> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

const DESCRIBE_PROMPT =
  "Extract and transcribe all text visible in this image. Then provide a detailed description of any non-text visual content. Format your response as markdown.";

/** Return the MIME type for an image file, or throw on unknown extension. */
function mimeTypeForExtension(ext: string): LLMImage["mediaType"] {
  const mimeType = EXTENSION_TO_MIME[ext.toLowerCase()];
  if (!mimeType) {
    throw new Error(
      `Unsupported image extension "${ext}". Supported: ${Object.keys(EXTENSION_TO_MIME).join(", ")}`,
    );
  }
  return mimeType;
}

/** The active provider's image call. Throws when it cannot send images or lacks its credential. */
function requireImageProvider(): (image: LLMImage) => Promise<string> {
  const scope = compilerModelScope();
  if (scope) return scope.refuse(new CompilerOperationError("ambient_provider_blocked"));
  // Before building the provider: some SDKs refuse a blank key with a less helpful message. A host that
  // supplies its own provider needs no credential from the environment.
  if (!hasProviderOverride()) ensureActiveChatProviderAvailable();
  const provider = getProvider();
  const name = getActiveProviderName();
  const describeImage = provider.describeImage?.bind(provider);
  if (!describeImage) {
    throw new Error(
      `Image ingest needs a provider that can send images. Current provider: "${name}". ` +
        `Set LLMWIKI_PROVIDER to anthropic, openai, ollama or another OpenAI-compatible provider.`,
    );
  }
  return (image) => describeImage(DESCRIBE_PROMPT, image, IMAGE_DESCRIBE_MAX_TOKENS).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Provider "${name}" could not describe the image: ${reason}\n` +
        `  If its model cannot read images, set LLMWIKI_MODEL to one that can.`,
      { cause: error },
    );
  });
}

/**
 * Ingest a local image file using LLM vision for OCR and description.
 *
 * @param filePath - Absolute or relative path to an image file.
 * @returns An object with a title derived from the filename and the extracted content.
 * @throws When the provider cannot send images or on read/API failure.
 */
export default async function ingestImage(filePath: string): Promise<IngestedSource> {
  const describe = requireImageProvider();
  const mediaType = mimeTypeForExtension(path.extname(filePath));
  const data = (await readFile(filePath)).toString("base64");
  return { title: titleFromFilename(filePath), content: await describe({ mediaType, data }) };
}
