/**
 * @file test/compile-dry-run-surfaces.test.ts
 * @description The classic `compile --dry-run` at its edges and seams
 * (mocked provider, no network):
 * - a PENDING intent journal is not recovered: no byte changes, a warning,
 *   and a verdict qualified by the revert that may change the plan; an
 *   UNSAFE journal makes the verdict a refusal, never "would run";
 * - the CLI prints the plan as the WHOLE of stdout (planning runs quiet);
 * - the SDK `WikiCore.compileDryRun` needs no credential and calls no model;
 *   `compile({ rebuildSources })` refuses an invalid id BEFORE the provider
 *   credential check; a dry run refuses batch-run options.
 */

import { describe, expect, it } from "bun:test";
import { mocked } from "./fixtures/provider-double.js";
import { compileDryRun } from "../src/compiler/compile-dry-run.js";
import type { CompileDryRunPlanV1 } from "../src/compiler/dry-run-plan.js";
import { compileAndReport } from "../src/compiler/index.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { createWikiCore } from "../src/sdk/core.js";
import { stubProvider, useEmptyExtractionProject } from "./fixtures/empty-extraction-project.js";
import { runCLI } from "./fixtures/run-cli.js";
import { expectTreeUnchanged } from "./fixtures/tree-snapshot.js";
import { plantPendingTwoTargetBatch, writeJournal } from "./trust/journal-fixture.js";

const { ctx } = useEmptyExtractionProject("dry-run-surfaces");

/** Compile the fixture's `a.md`, then forbid every model call and drop the credential. */
async function compiledThenOffline(): Promise<void> {
  stubProvider();
  await compileAndReport(ctx.dir);
  for (const method of ["toolCall", "complete"] as const) {
    mocked(AnthropicProvider.prototype[method]).mockImplementation(async () => { throw new Error("a dry run called the model"); });
  }
  delete process.env.ANTHROPIC_API_KEY;
}

describe("dry run and the intent journal (no recovery)", () => {
  it("reports a pending journal batch without reverting it, and qualifies the verdict", async () => {
    await compiledThenOffline();
    await plantPendingTwoTargetBatch(ctx.dir, "wiki/concepts", "batch-pending");
    const plan = await expectTreeUnchanged(ctx.dir, () => compileDryRun(ctx.dir, { rebuildSources: ["a.md"] }));
    expect(plan.verdict).toMatch(/^a compile would run this plan, after reverting a pending journal batch \(which may change this plan\)$/);
    expect(plan.warnings.join(" ")).toMatch(/did not finish/);
  });

  it("makes an unsafe journal a refusal verdict, touching nothing", async () => {
    await compiledThenOffline();
    await writeJournal(ctx.dir, "batch-malformed", "{ not a journal batch");
    const plan = await expectTreeUnchanged(ctx.dir, () => compileDryRun(ctx.dir, { rebuildSources: ["a.md"] }));
    expect(plan.verdict).toMatch(/^refuses before any work: the intent journal is unsafe or unreadable/);
  });
});

describe("dry run at the CLI and SDK seams", () => {
  it("prints the plan as the whole of stdout from a child CLI with no credential", async () => {
    await compiledThenOffline();
    const result = await expectTreeUnchanged(ctx.dir, () => runCLI(["compile", "--dry-run", "--rebuild-source", "a.md"], ctx.dir, { ANTHROPIC_API_KEY: "" }));
    expect(result.code).toBe(0);
    const plan = JSON.parse(result.stdout) as CompileDryRunPlanV1;
    expect(plan).toMatchObject({ mode: "classic", selected: [{ file: "a.md", detected: "unchanged" }], counts: { toExtract: 1 } });
  });

  it("serves WikiCore.compileDryRun keyless and refuses an invalid rebuild id before the credential check", async () => {
    await compiledThenOffline();
    const core = createWikiCore({ root: ctx.dir });
    const plan = await core.compileDryRun({ rebuildSources: ["./a.md", "a.md"] });
    expect(plan).toMatchObject({ dryRun: true, rebuildSources: ["a.md"], counts: { forced: 1 } });
    await expect(core.compile({ rebuildSources: ["../escape.md"] })).rejects.toThrow(/compile_rebuild_source_refused/);
    await expect(core.compile({ rebuildSources: ["a.md"] })).rejects.toThrow(/ANTHROPIC_API_KEY|credential|API key/i);
    await expect(core.compileDryRun({ batchSize: 1 } as never)).rejects.toThrow(/apply only to a real batch run/);
  });
});
