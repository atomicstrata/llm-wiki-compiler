/**
 * Source-state snapshot helpers shared between the live compile path and the
 * review-candidate path.
 *
 * The compile pipeline normally persists a `SourceState` entry for every
 * extracted source so subsequent compiles can skip unchanged inputs. When
 * compile runs in `--review` mode, page writes are deferred — but the same
 * per-source state still needs to land on approval, otherwise approved
 * sources stay marked as "new/changed" forever and reproduce duplicate
 * candidates on every compile.
 *
 * This module produces a `Record<sourceFile, SourceState>` snapshot from the
 * extraction results so it can ride along inside each `ReviewCandidate` and
 * be flushed to `.llmwiki/state.json` at approval time.
 */

import type { CompileAccess } from "./compile-access.js";
import { extractionSourceHash } from "./extraction-snapshot.js";
import { slugify } from "../utils/markdown.js";
import type { ExtractionResult } from "./deps.js";
import type { MergedConcept } from "./types.js";
import type { SourceState } from "../utils/types.js";
import { recordTime } from "../utils/record-time.js";

/**
 * Compute a per-source state snapshot keyed by source filename.
 *
 * Hashes the text each contributing source was extracted from (not the file
 * as it is later on disk) so each candidate carries the incremental-state
 * payload required to mark its sources compiled on approval. Pure: it reads no
 * store, so every compile builds it, including a plain one that may still hold
 * a page over a person's edit. Whether a source can still be read is checked
 * separately by {@link requireSourcesReadable}. Sources with no extracted concepts are
 * skipped — we only mark sources compiled when extraction succeeded, mirroring
 * the live path's behaviour.
 *
 * @param extractions - Extraction results from the compile pipeline.
 * @returns Map of source filename → SourceState ready for state.json.
 */
export function buildExtractionSourceStates(extractions: ExtractionResult[]): Record<string, SourceState> {
  const snapshot: Record<string, SourceState> = {};
  const compiledAt = recordTime();

  for (const result of extractions) {
    if (result.concepts.length === 0) continue;
    snapshot[result.sourceFile] = buildEntry(result, compiledAt);
  }

  return snapshot;
}

/**
 * Fail when a source is gone or can no longer be read, so no proposal is staged
 * for it: a proposal defers the state write, and the next run could not see the
 * deletion. Only readability matters; the hash read here is discarded.
 */
export async function requireSourcesReadable(access: CompileAccess, sourceStates: Record<string, SourceState>): Promise<void> {
  for (const sourceFile of Object.keys(sourceStates)) await access.hashSource(sourceFile);
}

/**
 * {@link requireSourcesReadable} for a plain compile, which stages only the
 * pages it holds over an unresolved edit. An unreadable source is an error only
 * when such a page draws on it; any other page is built from the extracted text.
 */
export async function requireHeldSourcesReadable(
  access: CompileAccess,
  sourceStates: Record<string, SourceState>,
  pages: readonly Pick<MergedConcept, "slug" | "sourceFiles">[],
): Promise<void> {
  for (const sourceFile of Object.keys(sourceStates)) {
    const failure = await access.hashSource(sourceFile).then(() => undefined, (error: unknown) => ({ error }));
    if (failure === undefined) continue;
    for (const page of pages) {
      if (page.sourceFiles.includes(sourceFile) && await access.hasUnresolvedEdit(page.slug)) throw failure.error;
    }
  }
}

/** Build a single SourceState entry for one extraction result. */
function buildEntry(result: ExtractionResult, compiledAt: string): SourceState {
  // The hash of the text that was extracted. Hashing the file again here would
  // record an edit saved during the model call against content built from the
  // old text, and the next compile would skip the source as unchanged.
  return {
    hash: extractionSourceHash(result.sourceContent),
    concepts: result.concepts.map((concept) => slugify(concept.concept)),
    compiledAt,
  };
}

/**
 * Filter a global source-state snapshot down to entries relevant to a
 * specific candidate. A candidate carries only the source-state entries
 * for sources that actually contributed to it, so on approval we can
 * persist a minimal, accurate slice into state.json.
 *
 * @param allStates - Global per-source snapshot from buildExtractionSourceStates.
 * @param sourceFiles - Source filenames that contributed to the candidate.
 */
export function pickStatesForSources(
  allStates: Record<string, SourceState>,
  sourceFiles: string[],
): Record<string, SourceState> {
  const picked: Record<string, SourceState> = {};
  for (const file of sourceFiles) {
    const entry = allStates[file];
    if (entry) picked[file] = entry;
  }
  return picked;
}
