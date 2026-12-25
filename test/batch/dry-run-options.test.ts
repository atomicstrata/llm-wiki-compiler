/**
 * @file test/batch/dry-run-options.test.ts
 * @description A SEGMENTED `compile --dry-run` refuses the options a real batch
 * compile refuses (`--review`, `--no-pages-limit`), with the same refusal code,
 * before any credential check and without writing: the CLI (no credential) and
 * the SDK entry agree with the real compile of the same project. Embeddings are
 * not part of this contract: a dry run reports that refusal in its plan.
 */

import { describe, expect, it } from "bun:test";
import { runCLI } from "../fixtures/run-cli.js";
import { expectTreeUnchanged } from "../fixtures/tree-snapshot.js";
import { dryRunWithoutModel, inReaders } from "./dry-run-helpers.js";
import { EMBEDDINGS_OFF, makeTwin, sourceNaming, TWIN_CASE_TIMEOUT_MS, useTwinFixture, type Twin } from "./helpers.js";

const NO_CREDENTIAL_ENV = { ANTHROPIC_API_KEY: "", LLMWIKI_PROVIDER: "anthropic" };
const REFUSED_FLAGS = [["--review", "--review"], ["--no-pages-limit", "--no-pages-limit"]] as const;

let twin: Twin;

useTwinFixture(() => twin);

describe("compile --dry-run option refusals (segmented)", () => {
  for (const [flag, named] of REFUSED_FLAGS) {
    it(`refuses ${flag} like the real compile: same code, no credential, no write`, async () => {
      twin = await makeTwin({ "alpha.md": sourceNaming("Alpha", "Shared Idea") });
      const real = await runCLI(["compile", "--no-embeddings", flag], twin.segmented, NO_CREDENTIAL_ENV);
      expect(real.code).toBe(1);
      expect(real.stderr).toContain("compile_batch_unsupported_option");
      const dry = await expectTreeUnchanged(twin.segmented, () => runCLI(["compile", "--dry-run", "--no-embeddings", flag], twin.segmented, NO_CREDENTIAL_ENV), inReaders);
      expect(dry.code).toBe(1);
      expect(dry.stderr).toContain("compile_batch_unsupported_option");
      expect(dry.stderr).toContain(named);
      expect(dry.stdout).toBe("");
    }, TWIN_CASE_TIMEOUT_MS);
  }

  it("refuses the same options through the SDK entry and still plans the supported ones", async () => {
    twin = await makeTwin({ "alpha.md": sourceNaming("Alpha", "Shared Idea") });
    await expect(dryRunWithoutModel(twin.segmented, { review: true, ...EMBEDDINGS_OFF })).rejects.toThrow("--review");
    await expect(dryRunWithoutModel(twin.segmented, { noPagesLimit: true, ...EMBEDDINGS_OFF })).rejects.toThrow("--no-pages-limit");
    expect((await dryRunWithoutModel(twin.segmented, EMBEDDINGS_OFF)).mode).toBe("batch");
  }, TWIN_CASE_TIMEOUT_MS);

  it("leaves an ordinary project's dry run of these options untouched", async () => {
    twin = await makeTwin({ "alpha.md": sourceNaming("Alpha", "Shared Idea") });
    expect((await dryRunWithoutModel(twin.plain, { review: true, noPagesLimit: true })).mode).toBe("classic");
  }, TWIN_CASE_TIMEOUT_MS);
});
