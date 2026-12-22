/**
 * @file test/scale-measure/failures.test.ts
 * @description A failed measurement child must make the driver fail after its
 * partial result has been recorded, for both build and operation stages.
 */

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "bun:test";
import { runMeasurements } from "./run.js";

/**
 * A PATH directory that serves real Git and NO Node. POSIX: a directory holding only a symlink to the real `git`.
 * Windows: the directory that holds `git.exe` itself (Git for Windows' `cmd`, which has no node), so no symlink
 * privilege is needed (creating symlinks requires a privilege or Developer Mode there). Either way the result is
 * PROVEN: `git --version` runs with that PATH alone and `node` does not resolve on it.
 */
async function gitOnlyDirectory(root: string): Promise<string> {
  const git = Bun.which("git");
  if (git === null) throw new Error("git is required on PATH for the measurement provenance");
  let directory: string;
  if (process.platform === "win32") {
    directory = path.dirname(git);
  } else {
    directory = path.join(root, "git-only");
    await mkdir(directory);
    await symlink(git, path.join(directory, "git"));
  }
  expect(Bun.which("node", { PATH: directory })).toBeNull();
  expect(execFileSync(git, ["--version"], { encoding: "utf8", env: { PATH: directory, SystemRoot: process.env.SystemRoot } })).toContain("git version");
  return directory;
}

/** Keep Git available for provenance while making measured Node unavailable. */
async function expectChildFailure(name: string): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "llmwiki-measure-failure-"));
  const out = path.join(root, "result.json");
  const priorPath = process.env.PATH;
  const gitOnly = await gitOnlyDirectory(root);
  process.env.PATH = gitOnly;
  try {
    await expect(runMeasurements(out, [[name, name === "calibration" ? 0 : 1]], path.join(root, "work"))).rejects.toThrow("measurement child failed");
    const result = JSON.parse(await readFile(out, "utf8")) as { entries: Array<{ failed?: boolean }> };
    expect(result.entries[0]?.failed).toBe(true);
  } finally {
    if (priorPath === undefined) delete process.env.PATH;
    else process.env.PATH = priorPath;
    await rm(root, { recursive: true, force: true });
  }
}

it("fails when a build child fails", async () => {
  await expectChildFailure("indexed");
});

it("fails when an operation child fails", async () => {
  await expectChildFailure("calibration");
});
