/**
 * @file test/scale/downgrade-plan-file-portable.test.ts
 * @description The saved-plan read of `llmwiki scale downgrade --apply|--cancel <plan>` on a runtime WITHOUT
 * `O_NOFOLLOW` (the Windows shape, simulated on any host by hiding the flag and reporting `win32`). A plan path that
 * is a symlink must still be refused as an invalid plan and never followed, a directory, a FIFO and a missing path
 * keep their typed refusals, and the byte cap still bounds the read. Native Windows is not exercised here: the
 * simulation proves the code takes the portable no-follow branch and keeps the POSIX messages, not NTFS behaviour.
 */
import { truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { downgrade, expectSymlinkedPlanRefused, expectUnusablePlansRefused, invalidPlan, MODES } from "../fixtures/downgrade-plan-harness.js";
import { missingFlagsFs, setNoFollowFlagsMissing } from "../fixtures/missing-nofollow-flags.js";
import { useTemporaryCwd } from "../fixtures/temporary-cwd.js";

vi.mock("node:fs", () => missingFlagsFs());

const PLAN_CAP_BYTES = 16 * 1024 * 1024;

let root: string;
useTemporaryCwd("llmwiki-downgrade-portable-", async (dir) => { root = dir; });
beforeEach(() => setNoFollowFlagsMissing(true, "win32"));
afterEach(() => setNoFollowFlagsMissing(false));

describe("a plan path on a runtime without O_NOFOLLOW", () => {
  it.each(MODES)("refuses a symlink to a regular file and never reads through it (--%s)", async (mode) => {
    await expectSymlinkedPlanRefused(root, mode);
  });

  it.each(MODES)("keeps the refusals for a directory, a FIFO and a missing path (--%s)", async (mode) => {
    await expectUnusablePlansRefused(root, mode);
  });

  it.each(MODES)("still reads a regular file within the cap and refuses one over it (--%s)", async (mode) => {
    await writeFile(path.join(root, "text.json"), "not a plan");
    expect(await downgrade(mode, path.join(root, "text.json"))).toEqual(invalidPlan("the plan is not valid JSON"));
    const big = path.join(root, "big.json");
    await writeFile(big, "");
    await truncate(big, 4 * PLAN_CAP_BYTES);
    expect(await downgrade(mode, big)).toEqual(invalidPlan(`${big} is larger than a plan`));
  });
});
