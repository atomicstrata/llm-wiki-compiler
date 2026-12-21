/**
 * @file test/preparations/attempt-fixture-failure.test.ts
 * @description Staging needs strict durable writes, which are refused where no strict mechanism exists (injected
 * here: flags missing on a non-Windows platform, so it holds on every host). The real `stagePreparationLocked` must then refuse with the typed unsupported error
 * before ANY publication, and the fixtures must clean up only the temp roots they created themselves. POSIX
 * simulates the missing flags; a control keeps real staging working when the runtime has them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { missingFlagsFs, runtimeSupportsStrictDurability, setNoFollowFlagsMissing } from "../fixtures/missing-nofollow-flags.js";
import { restoreEnv, stubEnv } from "../stubs.js";
import { stagePreparationLocked } from "../../src/preparations/stage.js";
import { AtomicWriteStrictDurabilityUnsupportedError } from "../../src/utils/atomic-write.js";
import { rethrowAfterCleanup, stagePreparation, stagePreparationIn, stageRunningPreparation } from "./attempt-fixture.js";
import { fixturePlan, stageRequest } from "./store-fixture.js";

vi.mock("node:fs", () => missingFlagsFs());

let container: string;
beforeEach(async () => {
  container = await mkdtemp(path.join(tmpdir(), "llmwiki-attempt-fixture-failure-"));
  stubEnv("TMPDIR", container);
  stubEnv("TEMP", container);
  stubEnv("TMP", container);
});
afterEach(async () => {
  setNoFollowFlagsMissing(false);
  restoreEnv();
  await rm(container, { recursive: true, force: true });
});

describe("fixture failure cleanup reporting", () => {
  it("rethrows the primary error unchanged when cleanup succeeds, and both errors when both fail", async () => {
    const primary = new Error("primary");
    await expect(rethrowAfterCleanup(primary, async () => {})).rejects.toBe(primary);
    const cleanupFailure = new Error("cleanup");
    const both = await rethrowAfterCleanup(primary, async () => { throw cleanupFailure; }).catch((error: unknown) => error);
    expect(both).toBeInstanceOf(AggregateError);
    expect((both as AggregateError).errors).toEqual([primary, cleanupFailure]);
  });
});

describe("staging without no-follow directory support", () => {
  it("refuses the real stagePreparationLocked on a fresh empty root before any publication", async () => {
    setNoFollowFlagsMissing(true);
    const root = path.join(container, "project");
    await mkdir(root);
    await expect(stagePreparationLocked(root, stageRequest(fixturePlan() as never))).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect(await readdir(root)).toEqual([]);
  });

  it("removes the fixture's own temp root when staging fails, leaving the original error", async () => {
    setNoFollowFlagsMissing(true);
    await expect(stagePreparation()).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    await expect(stageRunningPreparation()).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect(await readdir(container)).toEqual([]);
  });

  it("never removes a caller-owned root when staging into it fails", async () => {
    setNoFollowFlagsMissing(true);
    const owned = path.join(container, "caller-owned");
    await mkdir(owned);
    await expect(stagePreparationIn(owned)).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
    expect((await stat(owned)).isDirectory()).toBe(true);
  });

  it("control: the real runtime stages when it has the flags and refuses typed when it does not", async () => {
    setNoFollowFlagsMissing(false); // the real runtime: strict durability is supported on POSIX and, now, on Windows
    if (!runtimeSupportsStrictDurability) {
      await expect(stagePreparation()).rejects.toBeInstanceOf(AtomicWriteStrictDurabilityUnsupportedError);
      expect(await readdir(container)).toEqual([]);
      return;
    }
    const staged = await stagePreparation();
    try {
      expect((await stat(staged.root)).isDirectory()).toBe(true);
      expect(staged.binding.runId).toBeDefined();
    } finally {
      await staged.cleanup();
    }
    expect(await readdir(container)).toEqual([]);
  });
});
