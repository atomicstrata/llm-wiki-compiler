/**
 * @file test/batch/rebuild-source.test.ts
 * @description `compile --rebuild-source` on the batch compile (twin
 * projects, mocked provider, no network):
 * - a forced rebuild of a stable source (whose fresh extraction now answers
 *   differently) and of a shared owner, alongside an unrelated changed
 *   source, leaves exactly what the incumbent leaves (pages, index, MOC,
 *   compile state);
 * - the canonical selection is part of the run's identity: an interrupted
 *   run refuses to resume under a different selection or under none, and
 *   resumes under the same one (in any spelling) to the incumbent's result;
 * - `--restart` supersedes it and starts over from the current inputs.
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { readState } from "../../src/utils/state.js";
import { interruptForcedRun } from "./dry-run-helpers.js";
import { compileTwins, compileUnderTestProvider, makeTwin, snapshotOf, sourceNaming, stubDeterministicProvider, TWIN_CASE_TIMEOUT_MS, useTwinFixture, EMBEDDINGS_OFF, type Twin } from "./helpers.js";

const SOURCES = {
  "alpha.md": sourceNaming("Alpha", "Shared Idea", "Alpha Only"),
  "gamma.md": sourceNaming("Gamma", "Shared Idea"),
  "delta.md": sourceNaming("Delta", "Delta Only"),
  "epsilon.md": sourceNaming("Epsilon", "Epsilon Early"),
};

let twin: Twin;

useTwinFixture(() => twin);

/** The deterministic double, except that Epsilon's (unchanged) text now yields a different concept than its committed extraction. */
function stubWithLateEpsilon(): void {
  stubDeterministicProvider(() => true, (system) => system.includes("# Epsilon")
    ? JSON.stringify({ withdrawn_slugs: ["epsilon-early"], concepts: [{ concept: "Epsilon Late", summary: "Epsilon Late summary.", is_new: true, tags: ["epsilon"] }] })
    : undefined);
}

describe("compile --rebuild-source (batch)", () => {
  it("leaves what the incumbent leaves for a forced re-extraction and shared owner beside an unrelated change", async () => {
    twin = await makeTwin(SOURCES);
    await compileTwins(twin, 2);
    for (const root of [twin.plain, twin.segmented]) await writeFile(path.join(root, "sources", "delta.md"), sourceNaming("Delta", "Delta Only", "Delta More"));
    stubWithLateEpsilon();
    const rebuild = { rebuildSources: ["epsilon.md", "./alpha.md"], ...EMBEDDINGS_OFF };
    const plain = await compileUnderTestProvider(twin.plain, rebuild);
    const batch = await compileUnderTestProvider(twin.segmented, { batchSize: 2, ...rebuild });
    expect(batch).toMatchObject({ mode: "batch", compiled: plain.compiled, errors: [] });
    expect(plain.compiled).toBe(4);
    expect(await snapshotOf(twin.segmented)).toEqual(await snapshotOf(twin.plain));
    expect((await readState(twin.segmented)).sources["epsilon.md"]!.concepts).toEqual(["epsilon-late"]);
  }, TWIN_CASE_TIMEOUT_MS);

  it("refuses to resume under a different selection or none, and resumes under the same one", async () => {
    twin = await makeTwin(SOURCES);
    await interruptForcedRun(twin.segmented);
    await expect(compileUnderTestProvider(twin.segmented, EMBEDDINGS_OFF)).rejects.toThrow(/compile_batch_inputs_changed: .*--rebuild-source selection/);
    await expect(compileUnderTestProvider(twin.segmented, { rebuildSources: ["gamma.md"], ...EMBEDDINGS_OFF })).rejects.toThrow(/compile_batch_inputs_changed/);
    const resumed = await compileUnderTestProvider(twin.segmented, { rebuildSources: ["alpha.md", "./alpha.md"], ...EMBEDDINGS_OFF });
    expect(resumed).toMatchObject({ mode: "batch", batch: { phase: "done" } });
    await compileUnderTestProvider(twin.plain, EMBEDDINGS_OFF);
    await compileUnderTestProvider(twin.plain, { rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF });
    expect(await snapshotOf(twin.segmented)).toEqual(await snapshotOf(twin.plain));
  }, TWIN_CASE_TIMEOUT_MS);

  it("supersedes the interrupted run with --restart, under the ordinary (legacy) identity", async () => {
    twin = await makeTwin(SOURCES);
    await interruptForcedRun(twin.segmented);
    const restarted = await compileUnderTestProvider(twin.segmented, { restart: true, ...EMBEDDINGS_OFF });
    expect(restarted).toMatchObject({ mode: "batch", batch: { phase: "done" } });
    const quiet = stubDeterministicProvider();
    await compileUnderTestProvider(twin.segmented, EMBEDDINGS_OFF);
    expect(quiet.extractions).toEqual([]);
  }, TWIN_CASE_TIMEOUT_MS);
});
