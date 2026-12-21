/**
 * @file test/fixtures/downgrade-plan-harness.ts
 * @description What the saved-plan read suites of `llmwiki scale downgrade --apply|--cancel <plan>` share: running
 * the real command in either mode through `--json`, the exact typed refusal an unusable plan path must produce, and
 * the symlinked-plan case, which is the same assertion on a runtime with `O_NOFOLLOW` and on one without.
 */
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "bun:test";
import { scaleDowngradeCommand } from "../../src/commands/scale-downgrade.js";
import { jsonCommand } from "../catalog/cli-helpers.js";
import { makeNonRegularLeaf } from "./fifo.js";

export const MODES = ["apply", "cancel"] as const;
export type Mode = (typeof MODES)[number];
export type Envelope = { refusal?: { code: string; message: string } };

/** Run `scale downgrade --<mode> <file> --readers-offline --json`; returns the exit code and the envelope. */
export function downgrade(mode: Mode, file: string): Promise<{ code: number; envelope: Envelope }> {
  return jsonCommand(() => scaleDowngradeCommand({ [mode]: file, readersOffline: true, json: true }));
}

/** The exact typed refusal (exit 2) with `message`. */
export function invalidPlan(message: string): { code: number; envelope: Envelope } {
  return { code: 2, envelope: expect.objectContaining({ refusal: { code: "scale_downgrade_invalid_plan", message: `scale_downgrade_invalid_plan: ${message}` } }) };
}

/** A plan path that is a symlink to a regular file is refused as unopenable and never read through. */
export async function expectSymlinkedPlanRefused(root: string, mode: Mode): Promise<void> {
  await writeFile(path.join(root, "real.json"), "{}");
  await symlink(path.join(root, "real.json"), path.join(root, "plan.link"));
  const file = path.join(root, "plan.link");
  expect(await downgrade(mode, file)).toEqual(invalidPlan(`${file} cannot be opened as a regular file`));
}

/** A FIFO (where the host has one), a directory and a missing path are each refused with their typed message. */
export async function expectUnusablePlansRefused(root: string, mode: Mode): Promise<void> {
  await makeNonRegularLeaf(path.join(root, "plan.leaf"));
  await mkdir(path.join(root, "plan.dir"));
  const expected: ReadonlyArray<[string, string]> = [["plan.leaf", "is not a regular file"], ["plan.dir", "is not a regular file"],
    ["missing.json", "cannot be opened as a regular file"]];
  for (const [name, why] of expected) {
    const file = path.join(root, name);
    expect([name, await downgrade(mode, file)]).toEqual([name, invalidPlan(`${file} ${why}`)]);
  }
}
