/**
 * @file test/capability-providers/package-local-snapshot.test.ts
 * @description Bounded local-development provider snapshot regression tests.
 * Counts and bytes are reserved before traversal materializes provider files.
 */
import os from "node:os";
import path from "node:path";
import {
  appendFile, link, mkdir, mkdtemp, readdir, realpath, rename, symlink, writeFile,
} from "node:fs/promises";
import { afterEach, describe, expect, it } from "bun:test";
import { installLocalProvider } from "../../src/capability-providers/packages/local-install.js";
import { snapshotLocalProviderTree, type LocalProviderSnapshotOptions } from "../../src/capability-providers/packages/local-snapshot.js";
import { authorizeProviderPathsForTest } from "../../src/capability-providers/packages/paths.js";
import { readProviderInstallState } from "../../src/capability-providers/packages/state-store.js";
import {
  providerDistribution, removeProviderFixtureRoot,
} from "../fixtures/capability-provider-package.js";

const roots: string[] = [];

afterEach(async () => Promise.all(roots.splice(0).map(removeProviderFixtureRoot)));

describe("provider local snapshot ceilings", () => {
  it("rejects filesystem entry overflow before reading the overflowing entry", async () => {
    const fixture = await localFixture();
    await expectCapRefusal(fixture, { maximumFilesystemEntriesForTest: 0 }, /entry cap/);
  });

  it("rejects directory overflow before descending into the directory", async () => {
    const fixture = await localFixture();
    await expectCapRefusal(fixture, { maximumDirectoriesForTest: 0 }, /directory cap/);
  });

  it("rejects a file that grows after its bounded size reservation", async () => {
    const fixture = await localFixture();
    let grew = false;
    await expect(installLocalProvider(fixture.paths, {
      ...localRequest(fixture),
      snapshotOptionsForTest: {
        afterFileStatForTest: async (leaf: string) => {
          await appendFile(leaf, "!");
          grew = true;
        },
      },
    })).rejects.toThrow(/changed while snapshotting/);
    expect(grew).toBe(true);
    await expectNoInstalls(fixture.paths);
  });
});

describe("provider local snapshot link defenses", () => {
  it("rejects a source file hard-linked outside after its opening stat", async () => {
    const fixture = await localFixture();
    let reads = 0;
    await expect(installLocalProvider(fixture.paths, {
      ...localRequest(fixture),
      snapshotOptionsForTest: {
        afterFileStatForTest: async (leaf) => {
          await link(leaf, path.join(fixture.root, "outside-provider"));
        },
        beforeFileReadForTest: async () => { reads += 1; },
      },
    })).rejects.toThrow(/changed while snapshotting/);
    expect(reads).toBe(0);
    await expectNoInstalls(fixture.paths);
  });
});

describe("provider local snapshot directory binding", () => {
  it("refuses a source root that is a directory link before reading anything", async () => {
    const { root, sourceRoot } = await localFixture();
    const alias = path.join(root, "alias");
    await linkDirectory(sourceRoot, alias);
    let reads = 0;
    await expect(snapshotLocalProviderTree(alias, { beforeFileReadForTest: async () => { reads += 1; } }))
      .rejects.toThrow("local provider source must be an exact regular directory");
    expect(reads).toBe(0);
  });

  it("refuses a subdirectory swapped for a link to outside bytes before it is opened", async () => {
    const { root, sourceRoot, outside } = await outsideFixture();
    let swapped = 0;
    let reads = 0;
    await expect(snapshotLocalProviderTree(sourceRoot, {
      afterDirectoryStreamOpenForTest: async (_directory, relative) => {
        if (relative !== "") return;
        await rename(path.join(sourceRoot, "bin"), path.join(root, "bin-moved"));
        await linkDirectory(outside, path.join(sourceRoot, "bin")); swapped += 1;
      },
      beforeFileReadForTest: async () => { reads += 1; },
    })).rejects.toThrow("local provider source contains an unsupported leaf");
    expect(swapped).toBe(1);
    expect(reads).toBe(0);
    expect(await readdir(outside)).toEqual(["provider"]);
  });

  it("refuses a leaf parent replaced after binding, or proves the OS refused the replacement", async () => {
    const { root, sourceRoot, outside } = await outsideFixture();
    const parent = path.join(sourceRoot, "bin");
    // A holder object: a plain `let` assigned inside the hook would be typed as never-assigned afterwards.
    const hook: { attempt?: { swapped: true } | { refused: NodeJS.ErrnoException } } = {};
    let reads = 0;
    const outcome = await snapshotLocalProviderTree(sourceRoot, {
      beforeFileOpenForTest: async () => {
        try {
          await rename(parent, path.join(root, "bin-moved")); await linkDirectory(outside, parent);
          hook.attempt = { swapped: true };
        } catch (error) { hook.attempt = { refused: error as NodeJS.ErrnoException }; }
      },
      beforeFileReadForTest: async () => { reads += 1; },
    }).then((entries) => ({ entries }), (failure: Error) => ({ failure }));
    const attempt = hook.attempt;
    if (attempt === undefined) throw new Error("the replacement hook never ran");
    if ("swapped" in attempt) {
      expect(reads).toBe(0);
      expect((outcome as { failure: Error }).failure.message).toBe("local provider source changed while snapshotting");
    } else {
      // NTFS cannot rename a directory that is held open: not a substitution, so the original bytes are read once.
      expect(process.platform).toBe("win32");
      expect(attempt.refused).toMatchObject({ code: "EPERM", syscall: "rename", path: parent, dest: path.join(root, "bin-moved") });
      expect(reads).toBe(1);
      const entries = (outcome as { entries: readonly { relative: string; body: Buffer }[] }).entries;
      expect(entries.map((entry) => [entry.relative, entry.body.toString()])).toEqual([["bin/provider", "provider-bytes"]]);
    }
    expect(await readdir(outside)).toEqual(["provider"]);
  });
});

/** The local fixture plus an outside directory holding bytes that must never be read. */
async function outsideFixture() {
  const fixture = await localFixture();
  const outside = path.join(fixture.root, "outside");
  await mkdir(outside);
  await writeFile(path.join(outside, "provider"), "OUTSIDE-BYTES");
  return { ...fixture, outside };
}

/** A real directory link: a junction on Windows (no privilege needed), a symlink elsewhere. */
async function linkDirectory(target: string, link: string): Promise<void> {
  await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
}

async function localFixture() {
  const fixture = providerDistribution();
  const root = await temporaryRoot();
  const sourceRoot = path.join(root, "source");
  await mkdir(path.join(root, "config"));
  await mkdir(path.join(root, "cache"));
  await mkdir(path.join(sourceRoot, "bin"), { recursive: true });
  await writeFile(path.join(sourceRoot, "bin/provider"), "provider-bytes");
  const paths = await authorizeProviderPathsForTest({
    configRoot: path.join(root, "config"), cacheRoot: path.join(root, "cache"),
    nowForTest: () => new Date("2026-07-17T12:00:00Z"),
  } as never);
  return { fixture, paths, sourceRoot, root };
}

function localRequest(fixture: Awaited<ReturnType<typeof localFixture>>) {
  return {
    sourceRoot: fixture.sourceRoot,
    payload: fixture.fixture.payload,
    confirmedPackageDigest: String(fixture.fixture.envelope.payloadDigest),
  };
}

async function expectCapRefusal(
  fixture: Awaited<ReturnType<typeof localFixture>>,
  options: LocalProviderSnapshotOptions,
  expected: RegExp,
): Promise<void> {
  let reads = 0;
  await expect(installLocalProvider(fixture.paths, {
    ...localRequest(fixture),
    snapshotOptionsForTest: {
      ...options, beforeFileReadForTest: async () => { reads += 1; },
    },
  })).rejects.toThrow(expected);
  expect(reads).toBe(0);
  await expectNoInstalls(fixture.paths);
}

async function expectNoInstalls(
  paths: Awaited<ReturnType<typeof authorizeProviderPathsForTest>>,
): Promise<void> {
  expect(Object.keys((await readProviderInstallState(paths)).installs)).toHaveLength(0);
}

async function temporaryRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "llmwiki-provider-local-bounds-")));
  roots.push(root);
  return root;
}
