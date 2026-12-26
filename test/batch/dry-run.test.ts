/**
 * @file test/batch/dry-run.test.ts
 * @description The SEGMENTED `compile --dry-run` (twin projects, mocked
 * provider that refuses every call):
 * - its plan equals the classic plan of the plain twin (selection, counts,
 *   affected owners, known pages, call figures) for a forced rebuild beside
 *   an unrelated change and a deletion, and it calls no model;
 * - it changes no byte of the project outside the standard transient
 *   indexed-reader lease directory (no run store, state, page or lock);
 * - an active run is reported as resumable under its own selection and as
 *   refused under another; an embeddings refresh is reported as refused;
 * - a fresh child CLI (no provider credential) prints the plan, exits, and
 *   leaves no lease of its own behind (the test process keeps the lease it
 *   registered when it read the twin in-process); an invalid id refuses before the provider check.
 */

import { readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import type { CompileDryRunPlanV1 } from "../../src/compiler/dry-run-plan.js";
import { runCLI } from "../fixtures/run-cli.js";
import { expectTreeUnchanged } from "../fixtures/tree-snapshot.js";
import { dryRunWithoutModel, inReaders, interruptForcedRun, READERS_DIR } from "./dry-run-helpers.js";
import { compileTwins, makeTwin, sourceNaming, TWIN_CASE_TIMEOUT_MS, useTwinFixture, EMBEDDINGS_OFF, type Twin } from "./helpers.js";

const SOURCES = {
  "alpha.md": sourceNaming("Alpha", "Shared Idea", "Alpha Only"),
  "gamma.md": sourceNaming("Gamma", "Shared Idea"),
  "delta.md": sourceNaming("Delta", "Delta Only"),
  "omega.md": sourceNaming("Omega", "Omega Only"),
};

let twin: Twin;

useTwinFixture(() => twin);

/** The reader leases currently registered for `root` (this test process registers its own when it reads in-process). */
async function leasesOf(root: string): Promise<string[]> {
  return (await readdir(path.join(root, READERS_DIR)).catch(() => [] as string[])).filter((name) => name.endsWith(".lease")).sort();
}

/** The plan fields both bodies must agree on. */
const comparable = (plan: CompileDryRunPlanV1): unknown => ({
  selected: plan.selected, counts: plan.counts, affected: plan.affected, ownershipPages: plan.ownershipPages,
  estimates: plan.estimates, scope: plan.scope,
});

/** Compile both twins, then edit Delta and delete Omega on both. */
async function compiledTwinWithChanges(): Promise<void> {
  twin = await makeTwin(SOURCES);
  await compileTwins(twin, 2);
  for (const root of [twin.plain, twin.segmented]) {
    await writeFile(path.join(root, "sources", "delta.md"), sourceNaming("Delta", "Delta Only", "Delta More"));
    await unlink(path.join(root, "sources", "omega.md"));
  }
}

describe("compile --dry-run (segmented)", () => {
  it("plans what the classic dry run plans, calling no model and writing only reader metadata", async () => {
    await compiledTwinWithChanges();
    const plain = await dryRunWithoutModel(twin.plain, { rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF });
    const batch = await expectTreeUnchanged(twin.segmented, () => dryRunWithoutModel(twin.segmented, { rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF }), inReaders);
    expect(comparable(batch)).toEqual(comparable(plain));
    expect(batch).toMatchObject({ mode: "batch", verdict: "a new batch run would run this plan", counts: { forced: 1, changed: 1, deleted: 1, affected: 1, reuseEligible: 0 } });
  }, TWIN_CASE_TIMEOUT_MS);

  it("reports what the compile would do with an active run, and an embeddings refusal", async () => {
    twin = await makeTwin(SOURCES);
    await interruptForcedRun(twin.segmented);
    const verdicts = await expectTreeUnchanged(twin.segmented, async () => [
      (await dryRunWithoutModel(twin.segmented, { rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF })).verdict,
      (await dryRunWithoutModel(twin.segmented, EMBEDDINGS_OFF)).verdict,
      (await dryRunWithoutModel(twin.segmented)).verdict,
    ], inReaders);
    expect(verdicts[0]).toMatch(/^resumes active batch run [0-9a-f]{12} at phase orphan-deleted/);
    expect(verdicts[1]).toMatch(/^refuses: active batch run .*--restart/);
    expect(verdicts[2]).toMatch(/^refuses before any effect: .*--no-embeddings/);
  }, TWIN_CASE_TIMEOUT_MS);

  it("runs from a fresh child CLI with no credential and leaves no reader lease of its own behind", async () => {
    await compiledTwinWithChanges();
    const leasesBefore = await leasesOf(twin.segmented);
    const env = { ANTHROPIC_API_KEY: "", LLMWIKI_PROVIDER: "anthropic" };
    const args = ["compile", "--dry-run", "--no-embeddings", "--rebuild-source", "alpha.md", "./alpha.md"];
    const result = await expectTreeUnchanged(twin.segmented, () => runCLI(args, twin.segmented, env), inReaders);
    expect(result.code).toBe(0);
    const plan = JSON.parse(result.stdout) as CompileDryRunPlanV1;
    expect(plan).toMatchObject({ mode: "batch", rebuildSources: ["alpha.md"], counts: { toExtract: 3 } });
    const leasesAfter = await leasesOf(twin.segmented);
    expect(leasesAfter).toEqual(leasesBefore);
    expect(leasesAfter.every((name) => name.includes(`-${process.pid}-`))).toBe(true);
    const refused = await runCLI(["compile", "--rebuild-source", "../escape.md"], twin.segmented, env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("compile_rebuild_source_refused");
  }, TWIN_CASE_TIMEOUT_MS);
});
