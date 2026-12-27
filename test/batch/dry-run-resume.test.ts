/**
 * @file test/batch/dry-run-resume.test.ts
 * @description The segmented `compile --dry-run` against an ACTIVE run and
 * the read barriers (twin projects, mocked provider refusing every call):
 * - after a listed source is edited, the dry run reports the active run as
 *   refused, exactly as the real compile then refuses it (the compile's own
 *   read-only resume checks, not a policy-only guess);
 * - a resume refused for its policy or selection records NO attempt (it is
 *   validated on a read-only open before the attempt is written);
 * - a live retirement barrier or restore marker (fixture-owned, published
 *   through the supported helpers) refuses the dry run with nothing changed.
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { activeRunId, BatchRun } from "../../src/compiler/batch/run-store.js";
import { removeRestoreMarker, writeRestoreMarker } from "../../src/segments/restore-marker.js";
import { publishRetireBarrier, removeRetireBarrier } from "../../src/segments/retire-barrier.js";
import { serializeOwner } from "../../src/utils/lock-owner.js";
import { expectTreeUnchanged } from "../fixtures/tree-snapshot.js";
import { dryRunWithoutModel, inReaders, interruptForcedRun } from "./dry-run-helpers.js";
import { compileTwins, compileUnderTestProvider, EMBEDDINGS_OFF, makeTwin, sourceNaming, TWIN_CASE_TIMEOUT_MS, useTwinFixture, type Twin } from "./helpers.js";

const SOURCES = { "alpha.md": sourceNaming("Alpha", "Shared Idea"), "gamma.md": sourceNaming("Gamma", "Shared Idea") };

let twin: Twin;

useTwinFixture(() => twin);

/** Leave an active forced run on the segmented twin (interrupted before extract, its listing complete); returns its id. */
async function activeForcedRun(): Promise<string> {
  twin = await makeTwin(SOURCES);
  await interruptForcedRun(twin.segmented);
  return (await activeRunId(twin.segmented))!;
}

/** How many attempts run `runId` has recorded (read-only open). */
const attemptsOf = async (runId: string): Promise<number> => (await BatchRun.open(twin.segmented, runId)).meta.attempts.length;

describe("segmented dry run against an active run", () => {
  it("reports a listed-source edit as the refusal the real compile then gives", async () => {
    const runId = await activeForcedRun();
    await writeFile(path.join(twin.segmented, "sources", "gamma.md"), sourceNaming("Gamma", "Shared Idea", "Edited"));
    const plan = await expectTreeUnchanged(twin.segmented, () => dryRunWithoutModel(twin.segmented, { rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF }), inReaders);
    expect(plan.verdict).toMatch(new RegExp(`^refuses: active batch run ${runId} cannot resume \\(compile_batch_inputs_changed: sources/gamma\\.md`));
    await expect(compileUnderTestProvider(twin.segmented, { rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF })).rejects.toThrow(/compile_batch_inputs_changed: sources\/gamma\.md/);
  }, TWIN_CASE_TIMEOUT_MS);

  it("records no attempt when a resume is refused for its policy or selection", async () => {
    const runId = await activeForcedRun();
    const attempts = await attemptsOf(runId);
    await expect(compileUnderTestProvider(twin.segmented, EMBEDDINGS_OFF)).rejects.toThrow(/compile_batch_inputs_changed: .*--rebuild-source selection/);
    await expect(compileUnderTestProvider(twin.segmented, { rebuildSources: ["gamma.md"], ...EMBEDDINGS_OFF })).rejects.toThrow(/compile_batch_inputs_changed/);
    expect(await attemptsOf(runId)).toBe(attempts);
    await compileUnderTestProvider(twin.segmented, { rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF });
    expect(await attemptsOf(runId)).toBe(attempts + 1);
  }, TWIN_CASE_TIMEOUT_MS);
});

describe("segmented dry run under a read barrier", () => {
  it("refuses under a live retirement barrier and a restore marker, changing nothing", async () => {
    twin = await makeTwin(SOURCES);
    await compileTwins(twin, 2);
    const token = await publishRetireBarrier(twin.segmented, "d".repeat(64));
    await expectTreeUnchanged(twin.segmented, async () => { await expect(dryRunWithoutModel(twin.segmented, EMBEDDINGS_OFF)).rejects.toMatchObject({ code: "indexed_retirement_in_progress" }); }, inReaders);
    await removeRetireBarrier(twin.segmented, { token });
    const marker = { format: "llmwiki-indexed-restore-marker", version: 1, token: "e".repeat(32), backupDigest: "f".repeat(64), phase: "preflight", owner: JSON.parse(serializeOwner(process.pid)) as unknown, journal: null } as const;
    await writeRestoreMarker(twin.segmented, marker, null);
    await expectTreeUnchanged(twin.segmented, async () => { await expect(dryRunWithoutModel(twin.segmented, EMBEDDINGS_OFF)).rejects.toThrow(/restore/); }, inReaders);
    await removeRestoreMarker(twin.segmented, marker.token);
  }, TWIN_CASE_TIMEOUT_MS);
});
