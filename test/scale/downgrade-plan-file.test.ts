/**
 * @file test/scale/downgrade-plan-file.test.ts
 * @description How `llmwiki scale downgrade --apply|--cancel <plan>` reads the
 * saved plan file (F4), through the real `scaleDowngradeCommand` with `--json`
 * in a temporary working directory. It uses the repository's plan-file policy,
 * as `catalog gc --apply` does (test/indexed/gc-cli.test.ts): a regular file
 * opened O_NOFOLLOW|O_NONBLOCK, read through one handle, never more than the
 * cap plus one byte, and always closed.
 *
 * Witnessed, for BOTH saved-plan modes:
 *  - a regular file within the cap is read whole and handed to the plan parser;
 *    non-JSON text gets the parser's own refusal;
 *  - a FIFO is refused without hanging, as are a directory, a symlink to a
 *    regular file, and a missing path. Each is a typed
 *    `scale_downgrade_invalid_plan` envelope with exit 2;
 *  - a sparse file far over the cap is refused after reading exactly cap + 1
 *    bytes;
 *  - a file that is tiny when opened and grows past the cap while being read,
 *    with every read forced short, is still refused after exactly cap + 1
 *    bytes.
 *
 * The byte counts come from a spy on the FileHandle prototype's `read`. That
 * is test-side instrumentation only; no product API is added.
 *
 * Proof limit: valid applies and cancels are not run here. A valid apply from
 * a saved plan is covered end to end by test/scale/downgrade-cli.test.ts, and
 * the cancel effects by the downgrade-cancel suites, which call
 * cancelScaleDowngrade directly. Both modes share the one read changed here.
 */

import { open, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { downgrade, expectSymlinkedPlanRefused, expectUnusablePlansRefused, invalidPlan, MODES } from "../fixtures/downgrade-plan-harness.js";
import { NON_REGULAR_LEAF } from "../fixtures/fifo.js";
import { useTemporaryCwd } from "../fixtures/temporary-cwd.js";

/** The command's plan-file cap (src/commands/scale-downgrade.ts MAX_PLAN_FILE_BYTES). */
const PLAN_CAP_BYTES = 16 * 1024 * 1024;
/** A sparse size far over the cap; only cap + 1 bytes of it may ever be read. */
const FAR_OVER_CAP_BYTES = 4 * PLAN_CAP_BYTES;
/** The largest single read the growth witness lets through, so reads come back short. */
const SHORT_READ_BYTES = 1024 * 1024;
let root: string;
useTemporaryCwd("llmwiki-downgrade-plan-", async (dir) => { root = dir; });

/**
 * Spy on the FileHandle prototype's `read`, counting the bytes it actually returns.
 * Each request is capped at `maxRequest` bytes, and `beforeFirst` runs once before the first read.
 */
async function spyReads(maxRequest = Number.MAX_SAFE_INTEGER, beforeFirst?: () => Promise<void>): Promise<{ calls: number; bytes: number }> {
  const probe = await open(path.join(root, "probe"), "w");
  const prototype = Object.getPrototypeOf(probe) as { read: (...args: any[]) => Promise<{ bytesRead: number }> };
  await probe.close();
  const original = prototype.read;
  const seen = { calls: 0, bytes: 0 };
  vi.spyOn(prototype, "read").mockImplementation(async function (this: unknown, buffer: Buffer, offset: number, length: number, position: number) {
    if (seen.calls++ === 0 && beforeFirst) await beforeFirst();
    const result = await original.call(this, buffer, offset, Math.min(length, maxRequest), position);
    seen.bytes += result.bytesRead;
    return result;
  });
  return seen;
}

describe("a regular plan file within the cap", () => {
  it.each(MODES)("is read whole and parsed (--%s)", async (mode) => {
    await writeFile(path.join(root, "text.json"), "not a plan");
    expect(await downgrade(mode, path.join(root, "text.json"))).toEqual(invalidPlan("the plan is not valid JSON"));
  });
});

describe("an unusable plan path", () => {
  it.each(MODES)(`refuses a ${NON_REGULAR_LEAF} without hanging, a directory and a missing path (--%s)`, async (mode) => {
    await expectUnusablePlansRefused(root, mode);
  });

  // Separate from the case above so those refusals still run where creating a symlink needs a privilege.
  it.each(MODES)("refuses a symlink (--%s)", async (mode) => {
    await expectSymlinkedPlanRefused(root, mode);
  });
});

describe("the plan-file cap bounds the bytes actually read", () => {
  it.each(MODES)("refuses a sparse file far over the cap after reading cap + 1 bytes (--%s)", async (mode) => {
    const file = path.join(root, "big.json");
    await writeFile(file, "");
    await truncate(file, FAR_OVER_CAP_BYTES);
    const reads = await spyReads();
    expect(await downgrade(mode, file)).toEqual(invalidPlan(`${file} is larger than a plan`));
    expect([reads.calls > 0, reads.bytes]).toEqual([true, PLAN_CAP_BYTES + 1]);
  });

  it.each(MODES)("refuses a file that grows past the cap during short reads, after cap + 1 bytes (--%s)", async (mode) => {
    const file = path.join(root, "growing.json");
    await writeFile(file, "{}");
    const reads = await spyReads(SHORT_READ_BYTES, () => truncate(file, FAR_OVER_CAP_BYTES));
    expect(await downgrade(mode, file)).toEqual(invalidPlan(`${file} is larger than a plan`));
    expect([reads.calls > 1, reads.bytes]).toEqual([true, PLAN_CAP_BYTES + 1]);
  });
});
