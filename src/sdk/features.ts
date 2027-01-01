/**
 * @file src/sdk/features.ts
 * @description What this version of the package supports, for a host that must
 * know before it relies on an option. JavaScript ignores an option a version
 * does not know, so without this a caller could believe an older version had
 * honored one. A name is added when its option ships and is never reused.
 */

/** Options and methods this version has, by name. An older version has no such name, or no `SDK_FEATURES` at all. */
export const SDK_FEATURES = Object.freeze({
  /** `ingestedAt` on `ingest` and `ingestText`. */
  ingestedAt: true,
  /** `maxSourceChars` on `ingest` and `ingestText`. */
  maxSourceChars: true,
  /** `compiledAt` on `compile` and on a `runCompilerOperation` compile. */
  compiledAt: true,
  /** `removeSource`. */
  removeSource: true,
  /** `onProgress` on `compile` and on a `runCompilerOperation` compile. */
  onProgress: true,
  /** `maxPromptBytes` on `compile` and on a `runCompilerOperation` compile. */
  maxPromptBytes: true,
  /** `rebuildSources` on `compile` and on a `runCompilerOperation` compile. */
  rebuildSources: true,
  /** `sectionBytes` on `compile`, on a `runCompilerOperation` compile and on `compileDryRun`. */
  sectionBytes: true,
  /** `binaryEmbeddings` on a `runCompilerOperation` compile. */
  binaryEmbeddings: true,
  /** `maxEmbeddingBytes` on a `runCompilerOperation` compile. */
  maxEmbeddingBytes: true,
  /** `runCompilerStep`. */
  compilerStep: true,
} as const);
