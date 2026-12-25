/**
 * @file test/compile-dry-run-no-pages-limit.test.ts
 * @description `compile --dry-run --no-pages-limit` previews the compile that
 * option would really run. The unrestricted-extraction setting is a prompt
 * modifier that invalidates stored snapshots, so enabling it on a project
 * compiled without it, retaining it, and clearing it (a plain dry run of a
 * project compiled with it) each plan exactly the extractions the real compile
 * then performs. Checked through the SDK entry and the CLI, keyless, with no
 * model call and no write; a segmented project still refuses the option.
 */

import { describe, expect, it } from "bun:test";
import { compileDryRun } from "../src/compiler/compile-dry-run.js";
import type { CompileDryRunPlanV1 } from "../src/compiler/dry-run-plan.js";
import { compileAndReport } from "../src/compiler/index.js";
import { createWikiCore } from "../src/sdk/core.js";
import { forbidModelAndCredential, stubProvider, useEmptyExtractionProject } from "./fixtures/empty-extraction-project.js";
import { runCLI } from "./fixtures/run-cli.js";
import { expectTreeUnchanged } from "./fixtures/tree-snapshot.js";

const { ctx } = useEmptyExtractionProject("dry-run-no-pages-limit");

/** How a project was last compiled, and how the next compile would run. */
type Selection = { readonly compiledWith: boolean; readonly nextWith: boolean };

const CASES: ReadonlyArray<readonly [string, Selection, number]> = [
  ["enabling it on a project compiled without it", { compiledWith: false, nextWith: true }, 1],
  ["retaining it on a project compiled with it", { compiledWith: true, nextWith: true }, 0],
  ["clearing it on a project compiled with it", { compiledWith: true, nextWith: false }, 1],
  ["leaving it off on a project compiled without it", { compiledWith: false, nextWith: false }, 0],
];

/** Compile the fixture once with `compiledWith`, then forbid every model call and drop the credential. */
async function compiledThenOffline(compiledWith: boolean): Promise<void> {
  stubProvider();
  await compileAndReport(ctx.dir, { noPagesLimit: compiledWith });
  forbidModelAndCredential();
}

/** The compile the plan previewed, run for real with the same option and a working provider double. */
async function realCompiled(nextWith: boolean): Promise<number> {
  process.env.ANTHROPIC_API_KEY = "test-key";
  stubProvider();
  return (await compileAndReport(ctx.dir, { noPagesLimit: nextWith })).compiled;
}

describe("compile --dry-run --no-pages-limit parity (classic)", () => {
  for (const [name, { compiledWith, nextWith }, expected] of CASES) {
    it(`SDK: ${name} plans what the real compile runs`, async () => {
      await compiledThenOffline(compiledWith);
      const plan = await expectTreeUnchanged(ctx.dir, () => createWikiCore({ root: ctx.dir }).compileDryRun({ noPagesLimit: nextWith }));
      expect(plan.counts.toExtract).toBe(expected);
      expect(await realCompiled(nextWith)).toBe(plan.counts.toExtract);
    });

    it(`CLI: ${name} plans the same, keyless and without writing`, async () => {
      await compiledThenOffline(compiledWith);
      const flags = nextWith ? ["--dry-run", "--no-pages-limit"] : ["--dry-run"];
      const result = await expectTreeUnchanged(ctx.dir, () => runCLI(["compile", ...flags], ctx.dir, { ANTHROPIC_API_KEY: "" }));
      expect(result.code).toBe(0);
      expect((JSON.parse(result.stdout) as CompileDryRunPlanV1).counts.toExtract).toBe(expected);
    });
  }

  it("applies the option on the module entry too, not only the SDK wrapper", async () => {
    await compiledThenOffline(false);
    expect((await compileDryRun(ctx.dir, { noPagesLimit: true })).counts.toExtract).toBe(1);
  });
});
