/**
 * @file test/batch/concept-budget.test.ts
 * @description The explicit concept budget (`maxConceptsPerSource`) on the
 * batch compile of a segmented project (twin projects, mocked provider, no
 * network), over a MIXED source set (new, changed, unchanged and deleted
 * sources in one run):
 * - the segmented run leaves exactly what the incumbent leaves under the same budget;
 * - setting, changing or clearing the budget recompiles unchanged sources once,
 *   and repeating it recompiles nothing (the budget is a prompt modifier);
 * - an interrupted run refuses to resume under another budget (its policy digest
 *   binds it), and resumes under the same one.
 */

import { unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { dryRunWithoutModel, interruptBudgetedRun } from "./dry-run-helpers.js";
import { compileTwins, compileUnderTestProvider, EMBEDDINGS_OFF, makeTwin, snapshotOf, sourceNaming, stubDeterministicProvider, TWIN_CASE_TIMEOUT_MS, useTwinFixture, type Twin } from "./helpers.js";

const SOURCES = {
  "alpha.md": sourceNaming("Alpha", "Shared Idea"),
  "gamma.md": sourceNaming("Gamma", "Shared Idea"),
  "delta.md": sourceNaming("Delta", "Delta Only"),
  "omega.md": sourceNaming("Omega", "Omega Only"),
};

let twin: Twin;

useTwinFixture(() => twin);

/** Change Delta, delete Omega and add Sigma on both twins (a mixed change set). */
async function mixedChanges(): Promise<void> {
  for (const root of [twin.plain, twin.segmented]) {
    await writeFile(path.join(root, "sources", "delta.md"), sourceNaming("Delta", "Delta Only", "Delta More"));
    await writeFile(path.join(root, "sources", "sigma.md"), sourceNaming("Sigma", "Sigma Only"));
    await unlink(path.join(root, "sources", "omega.md"));
  }
}

describe("compile --max-concepts (batch)", () => {
  it("leaves what the incumbent leaves over a mixed run, then recompiles only when the budget changes", async () => {
    twin = await makeTwin(SOURCES);
    await compileTwins(twin, 2);
    await mixedChanges();
    stubDeterministicProvider();
    const options = { maxConceptsPerSource: 3, ...EMBEDDINGS_OFF };
    const plain = await compileUnderTestProvider(twin.plain, options);
    const batch = await compileUnderTestProvider(twin.segmented, { batchSize: 2, ...options });
    expect(batch).toMatchObject({ mode: "batch", compiled: plain.compiled, errors: [] });
    expect(await snapshotOf(twin.segmented)).toEqual(await snapshotOf(twin.plain));
    // Setting the budget promoted the unchanged sources: all four live sources were extracted again.
    expect(plain.compiled).toBe(4);
    const repeated = stubDeterministicProvider();
    await compileUnderTestProvider(twin.segmented, options);
    expect(repeated.extractions).toEqual([]);
    const changed = stubDeterministicProvider();
    await compileUnderTestProvider(twin.segmented, { maxConceptsPerSource: 4, ...EMBEDDINGS_OFF });
    expect(changed.extractions).toHaveLength(4);
    const cleared = stubDeterministicProvider();
    await compileUnderTestProvider(twin.segmented, EMBEDDINGS_OFF);
    expect(cleared.extractions).toHaveLength(4);
  }, TWIN_CASE_TIMEOUT_MS);

  it("plans the promotion in a dry run without calling a model, and refuses to resume under another budget", async () => {
    twin = await makeTwin(SOURCES);
    await compileTwins(twin, 2);
    const plan = await dryRunWithoutModel(twin.segmented, { maxConceptsPerSource: 2, ...EMBEDDINGS_OFF });
    expect(plan).toMatchObject({ mode: "batch", counts: { listed: 4, unchanged: 4, toExtract: 4 } });
    await interruptBudgetedRun(twin.segmented, 2);
    await expect(compileUnderTestProvider(twin.segmented, { maxConceptsPerSource: 3, ...EMBEDDINGS_OFF })).rejects.toThrow(/compile_batch_inputs_changed: .*compile policy/);
    const resumed = await compileUnderTestProvider(twin.segmented, { maxConceptsPerSource: 2, ...EMBEDDINGS_OFF });
    expect(resumed).toMatchObject({ mode: "batch", batch: { phase: "done" } });
  }, TWIN_CASE_TIMEOUT_MS);
});
