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
import type { SourceState } from "../utils/types.js";

/**
 * Compute a per-source state snapshot keyed by source filename.
 *
 * Hashes the text each contributing source was extracted from (not the file as it is later on disk) so each candidate carries the
 * incremental-state payload required to mark its sources compiled on
 * approval. Sources with no extracted concepts are skipped — we only mark
 * sources compiled when extraction succeeded, mirroring the live path's
 * behaviour.
 *
 * @param access - The project's access seam.
 * @param extractions - Extraction results from the compile pipeline.
 * @returns Map of source filename → SourceState ready for state.json.
 */
export async function buildExtractionSourceStates(
  access: CompileAccess,
  extractions: ExtractionResult[],
): Promise<Record<string, SourceState>> {
  const snapshot: Record<string, SourceState> = {};
  const compiledAt = new Date().toISOString();

  for (const result of extractions) {
    if (result.concepts.length === 0) continue;
    // Fails for a source that is gone or unreadable, so a proposal is never staged for it; the value is discarded.
    await access.hashSource(result.sourceFile);
    snapshot[result.sourceFile] = buildEntry(result, compiledAt);
  }

  return snapshot;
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
