/**
 * @file test/batch/compile-time.test.ts
 * @description The time given to a batch compile: it is what the run's pages,
 * index and state record, and an interrupted run continues only under the same
 * time, so one run never records two given times.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { readState } from "../../src/utils/state.js";
import { dryRunWithoutModel } from "./dry-run-helpers.js";
import { compileUnderTestProvider, EMBEDDINGS_OFF, failAdvanceInto, makeTwin, sourceNaming, stubDeterministicProvider, TWIN_CASE_TIMEOUT_MS, useTwinFixture, type Twin } from "./helpers.js";

const GIVEN = "2026-01-31T09:30:00.000Z";
const OTHER = "2026-02-01T09:30:00.000Z";

let twin: Twin | undefined;
useTwinFixture(() => twin);

describe("compiledAt (batch)", () => {
  it("is recorded throughout, and an interrupted run continues only with the time given when it is called", async () => {
    twin = await makeTwin({ "alpha.md": sourceNaming("Alpha", "Alpha Only"), "beta.md": sourceNaming("Beta", "Beta Only") });
    const root = twin.segmented;
    const given = { compiledAt: GIVEN, ...EMBEDDINGS_OFF };
    stubDeterministicProvider();
    failAdvanceInto("seeds");
    await expect(compileUnderTestProvider(root, { batchSize: 1, ...given })).rejects.toThrow("injected failure before seeds");
    for (const other of [{ ...given, compiledAt: OTHER }, EMBEDDINGS_OFF]) {
      await expect(compileUnderTestProvider(root, other)).rejects.toThrow(/compile_batch_inputs_changed: .*compiledAt/);
      expect((await dryRunWithoutModel(root, other)).verdict).toContain("compiledAt");
    }
    expect((await dryRunWithoutModel(root, given)).verdict).not.toContain("compiledAt");
    const changing = { ...given };
    const planning = dryRunWithoutModel(root, changing);
    changing.compiledAt = OTHER;
    expect((await planning).verdict).not.toContain("compiledAt");
    const compiling = compileUnderTestProvider(root, Object.assign(changing, given));
    changing.compiledAt = OTHER;
    expect(await compiling).toMatchObject({ mode: "batch", batch: { phase: "done" } });
    for (const page of ["wiki/concepts/alpha-only.md", "wiki/concepts/beta-only.md", "wiki/index.md"]) {
      expect(await readFile(path.join(root, page), "utf8")).toContain(GIVEN);
    }
    const times = Object.values((await readState(root)).sources).map((entry) => entry.compiledAt);
    expect(times).toEqual([GIVEN, GIVEN]);
  }, TWIN_CASE_TIMEOUT_MS);
});
