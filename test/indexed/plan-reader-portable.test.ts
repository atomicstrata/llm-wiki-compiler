/**
 * @file test/indexed/plan-reader-portable.test.ts
 * @description The saved-plan reader of `catalog gc --apply` and `catalog runs --retire` on a runtime WITHOUT
 * `O_NOFOLLOW` (the Windows shape, simulated on any host by hiding the flag and reporting `win32`; real on native
 * Windows). There `open(file, O_RDONLY | undefined)` follows a symlink, so the plan must be opened through the shared
 * no-follow helper, which refuses a link and proves the handle is the exact regular file. Pinned for BOTH commands:
 * a symlink to a valid-looking plan, a directory and an over-cap file are refused with the command's own typed
 * refusal (exit 2) and the unchanged wording (`is not a regular file`, `cannot be opened as a regular file`,
 * `is larger than`), and the link's target is never read as a plan.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { mkdir, symlink, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { allocateOwnedScratch, type OwnedScratch } from "../fixtures/owned-scratch.js";
import { missingFlagsFs, setNoFollowFlagsMissing } from "../fixtures/missing-nofollow-flags.js";
import { jsonCommand } from "../catalog/cli-helpers.js";

vi.mock("node:fs", () => missingFlagsFs());

import { catalogGcCommand, catalogRunsCommand } from "../../src/commands/catalog-maintenance.js";

const OVER_CAP_BYTES = 16 * 1024 * 1024 + 1;
type Envelope = { refusal?: { code: string; message?: string } };
let scratch: OwnedScratch | undefined;
const at = (name: string): string => path.join((scratch as OwnedScratch).dir, name);

const COMMANDS = [
  { label: "catalog gc --apply", code: "indexed_gc_plan_invalid", run: (file: string) => jsonCommand(() => catalogGcCommand({ apply: file, json: true, readersOffline: true })) },
  { label: "catalog runs --retire", code: "indexed_runs_plan_invalid", run: (file: string) => jsonCommand(() => catalogRunsCommand({ retire: file, json: true, readersOffline: true })) },
] as const;

beforeEach(async () => {
  scratch = undefined;
  scratch = await allocateOwnedScratch("llmwiki-plan-reader-");
  vi.spyOn(process, "cwd").mockReturnValue((scratch as OwnedScratch).dir);
  setNoFollowFlagsMissing(true, "win32");
});
afterEach(async () => {
  vi.restoreAllMocks();
  setNoFollowFlagsMissing(false);
  await scratch?.remove();
});

describe.each(COMMANDS)("$label without O_NOFOLLOW", ({ code, run }) => {
  async function refusal(file: string): Promise<{ exit: number; code: string | undefined; message: string }> {
    const { code: exit, envelope } = await run(file) as { code: number; envelope: Envelope };
    return { exit, code: envelope.refusal?.code, message: envelope.refusal?.message ?? "" };
  }

  it("refuses a symlink, even one to a readable file, as a file it cannot open as a regular file", async () => {
    await writeFile(at("real.json"), "{}");
    await symlink(at("real.json"), at("plan.link"));
    expect(await refusal(at("plan.link"))).toMatchObject({ exit: 2, code, message: expect.stringContaining("cannot be opened as a regular file") });
  });

  it("refuses a directory as not a regular file", async () => {
    await mkdir(at("plan.dir"));
    expect(await refusal(at("plan.dir"))).toMatchObject({ exit: 2, code, message: expect.stringContaining("is not a regular file") });
  });

  it("refuses a file over the cap and non-JSON text", async () => {
    await writeFile(at("big.json"), "");
    await truncate(at("big.json"), OVER_CAP_BYTES);
    await writeFile(at("text.json"), "not a plan");
    expect(await refusal(at("big.json"))).toMatchObject({ exit: 2, code, message: expect.stringContaining("is larger than") });
    expect(await refusal(at("text.json"))).toMatchObject({ exit: 2, code, message: expect.stringContaining("is not JSON") });
  });
});
