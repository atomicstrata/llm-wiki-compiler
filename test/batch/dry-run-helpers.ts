/**
 * @file test/batch/dry-run-helpers.ts
 * @description Shared pieces of the segmented dry-run and forced-rebuild
 * batch tests: the one directory a segmented dry run may write (the
 * supported-reader lease registry) as a snapshot exclusion, a dry run under a provider
 * that refuses every model call, and an interrupted forced run (a controlled
 * injected checkpoint failure right before the extract phase, after its
 * listing completed), here forced by a rebuild selection or run under a concept budget.
 */

import { expect } from "bun:test";
import { compileDryRun } from "../../src/compiler/compile-dry-run.js";
import type { CompileDryRunPlanV1 } from "../../src/compiler/dry-run-plan.js";
import type { CompileOptions } from "../../src/utils/types.js";
import { DeterministicProvider, withProvider } from "../helpers/deterministic-provider.js";
import { compileUnderTestProvider, EMBEDDINGS_OFF, failAdvanceInto, stubDeterministicProvider } from "./helpers.js";

/** The only directory a segmented dry run may write: the supported-reader lease registry. */
export const READERS_DIR = ".llmwiki/indexed-readers";

/** Whether `rel` lies in the reader-lease registry (excluded from "owned bytes unchanged" snapshots). */
export const inReaders = (rel: string): boolean => rel === READERS_DIR || rel.startsWith(`${READERS_DIR}/`);

/** The dry run of `root` under a provider that throws on any call, so a planned model call fails the test. */
export function dryRunWithoutModel(root: string, options: CompileOptions = {}): Promise<CompileDryRunPlanV1> {
  return withProvider(new DeterministicProvider(), () => compileDryRun(root, options));
}

/** Compile `root` (a segmented twin), then leave its forced rebuild of `alpha.md` interrupted (batches of one) right before extract. */
export async function interruptForcedRun(root: string): Promise<void> {
  stubDeterministicProvider();
  await compileUnderTestProvider(root, EMBEDDINGS_OFF);
  failAdvanceInto("extract");
  await expect(compileUnderTestProvider(root, { batchSize: 1, rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF })).rejects.toThrow("injected failure before extract");
}

/** Compile `root` (a segmented twin) under no budget, then leave its run under `budget` interrupted (batches of one) right before extract. */
export async function interruptBudgetedRun(root: string, budget: number): Promise<void> {
  stubDeterministicProvider();
  await compileUnderTestProvider(root, EMBEDDINGS_OFF);
  failAdvanceInto("extract");
  await expect(compileUnderTestProvider(root, { batchSize: 1, maxConceptsPerSource: budget, ...EMBEDDINGS_OFF })).rejects.toThrow("injected failure before extract");
}
