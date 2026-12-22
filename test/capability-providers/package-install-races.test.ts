/**
 * @file test/capability-providers/package-install-races.test.ts
 * @description Root-authorization race tests for provider package state. A
 * checked operator parent cannot be replaced before authorization completes.
 */
import os from "node:os";
import path from "node:path";
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "bun:test";
import { authorizeProviderPathsForTest } from "../../src/capability-providers/packages/paths.js";
import { authorizedProviderRoots } from "./provider-roots.js";
import {
  addProviderSource, installRemoteProvider, refreshProviderSource, type InstallRemoteProviderRequest,
} from "../../src/capability-providers/packages/remote-install.js";
import { readProviderInstallState } from "../../src/capability-providers/packages/state-store.js";
import { installBuiltinProvider } from "../../src/capability-providers/packages/builtin.js";
import { installLocalProvider } from "../../src/capability-providers/packages/local-install.js";
import type { LocalProviderSnapshotOptions } from "../../src/capability-providers/packages/local-snapshot.js";
import {
  authorizeBuiltinProviderReleaseForTest, type BuiltinProviderReleaseTestRequest,
} from "../../src/capability-providers/packages/builtin-release.js";
import { canonicalDigest } from "../../src/profile/templates/signing/canonical.js";
import {
  COORDINATE, distributionSeams, providerDistribution, removeProviderFixtureRoot, TAP,
} from "../fixtures/capability-provider-package.js";

const roots: string[] = [];

afterEach(async () => Promise.all(roots.splice(0).map(removeProviderFixtureRoot)));

describe("provider package install races", () => {
  it("rejects a config-root parent swapped to a symlink", async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "llmwiki-provider-race-")));
    roots.push(root);
    const parent = path.join(root, "operator");
    const moved = path.join(root, "operator-moved");
    const outside = path.join(root, "outside");
    await mkdir(parent);
    await mkdir(outside);
    const authorization = authorizeProviderPathsForTest({
      configRoot: path.join(parent, "config"), cacheRoot: path.join(parent, "cache"),
      afterAncestorCheckForTest: async () => {
        await rename(parent, moved);
        await symlink(outside, parent, process.platform === "win32" ? "junction" : "dir");
      },
    });
    await expect(authorization).rejects.toThrow(/operator root/);
  });
});

describe("provider package installer serialization", () => {
  it("serializes two installers into one immutable installation record", async () => {
    const fixture = providerDistribution();
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "llmwiki-provider-install-race-")));
    roots.push(root);
    const paths = await authorizedProviderRoots(root, () => new Date("2026-07-17T12:00:00Z"));
    await addProviderSource(paths, {
      name: "official", indexUrl: "https://tap.example/index.json", trustedKey: TAP.publicKey,
    });
    await refreshProviderSource(paths, "official", {
      seams: distributionSeams(fixture),
    });
    const request = {
      coordinate: COORDINATE, confirmedPackageDigest: fixture.envelope.payloadDigest as string,
      confirmedIndexDigest: canonicalDigest(fixture.index), seams: distributionSeams(fixture),
    };
    const [first, second] = await Promise.all([
      installRemoteProvider(paths, request), installRemoteProvider(paths, request),
    ]);
    expect(first.packageDigest).toBe(second.packageDigest);
    expect(Object.keys((await readProviderInstallState(paths)).installs)).toHaveLength(1);
  });
});

describe("provider package-cache confinement", () => {
  it("rejects a planted package-cache parent symlink", async () => {
    const fixture = providerDistribution();
    const { paths, root } = await racePaths();
    const outside = path.join(root, "outside"); await mkdir(outside);
    await symlink(outside, path.join(paths.providerCacheRoot, "packages"), process.platform === "win32" ? "junction" : "dir");
    await expect(installBuiltinFixture(paths, fixture)).rejects.toThrow(/root|unauthorized/);
  });

  it("rejects a package parent swapped after its binding check", async () => {
    await expectBuiltinRaceRefusal((outside, swap) => ({
      afterPackageParentCheckForTest: (directory: string) => swapForOutsideLink(directory, outside, swap),
    }));
  });

  it("rechecks the package parent after staging opens", async () => {
    await expectBuiltinRaceRefusal((outside, swap) => ({
      afterPackageStagingOpenForTest: (staging: string) => swapForOutsideLink(path.dirname(staging), outside, swap),
    }));
  });
});

describe("provider package staging confinement", () => {
  it("writes no bytes after the authorized staging directory is swapped", async () => {
    await expectBuiltinRaceRefusal((outside, swap) => ({
      afterStagingCheckBeforeTreeForTest: (staging: string) => swapForOutsideLink(staging, outside, swap),
    } as never), /changed|escaped|unauthorized|unavailable/);
  });
});

describe("provider local snapshot confinement", () => {
  it("rejects a selected source root swapped before traversal reads a file", async () => {
    const fixture = await localRaceFixture();
    await expectLocalRaceRefusal(fixture, {
      afterDirectoryStreamOpenForTest: async (_directory, relative) => {
        if (relative !== "") return;
        await rename(fixture.sourceRoot, fixture.movedRoot);
        await symlink(fixture.outsideRoot, fixture.sourceRoot, directoryLinkType());
      },
    });
  });

  it("rejects a nested source parent swapped before its file opens", async () => {
    const fixture = await localRaceFixture();
    await expectLocalRaceRefusal(fixture, {
      beforeFileOpenForTest: async () => {
        await rename(path.join(fixture.sourceRoot, "bin"), path.join(fixture.sourceRoot, "bin-moved"));
        await symlink(path.join(fixture.outsideRoot, "bin"), path.join(fixture.sourceRoot, "bin"), directoryLinkType());
      },
    });
  });
});

describe("provider download confinement", () => {
  it("rejects a download parent swapped after its binding check", async () => {
    await expectRemoteRaceRefusal((outside, swap) => ({
      afterDownloadParentCheckForTest: (directory: string) => swapForOutsideLink(directory, outside, swap),
    }));
  });

  it("rechecks the download parent after the temporary leaf opens", async () => {
    await expectRemoteRaceRefusal((outside, swap) => ({
      afterDownloadOpenForTest: (leaf: string) => swapForOutsideLink(path.dirname(leaf), outside, swap),
    }));
  });
});

/** What one race hook did: it really swapped the directory, or the OS refused the rename. */
interface SwapRecord {
  directory?: string;
  outcome?: "swapped" | { refused: NodeJS.ErrnoException };
}

/**
 * Replace one authorized directory with a real link to an outside root mid-install. Only the rename may be
 * refused by the OS (recorded, never counted as a substitution); a failing link creation is a setup error and
 * propagates, so it can never be mistaken for the protection under test.
 */
async function swapForOutsideLink(directory: string, outside: string, record: SwapRecord): Promise<void> {
  record.directory = directory;
  try {
    await rename(directory, `${directory}-moved`);
  } catch (error) {
    record.outcome = { refused: error as NodeJS.ErrnoException };
    return;
  }
  await symlink(outside, directory, directoryLinkType());
  record.outcome = "swapped";
}

/**
 * Check one race attempt. A swap that happened must be refused with `refusal`, leave `outside` empty and
 * register nothing. An OS-denied rename (Windows) must be exactly that, leave the original directory real,
 * leave `outside` empty, and let the install finish cleanly with one registration.
 */
async function expectRaceOutcome(
  race: { swap: SwapRecord; outside: string; paths: Awaited<ReturnType<typeof racePaths>>["paths"] },
  attempt: Promise<unknown>,
  refusal: RegExp,
): Promise<void> {
  const failure = await attempt.then(() => null, (error: Error) => error);
  const { directory, outcome } = race.swap;
  expect(outcome).toBeDefined();
  expect(await readdir(race.outside)).toEqual([]);
  const installs = Object.keys((await readProviderInstallState(race.paths)).installs);
  if (outcome === "swapped") {
    expect(failure?.message).toMatch(refusal);
    expect(installs).toHaveLength(0);
    return;
  }
  expect(process.platform).toBe("win32");
  expect(outcome!.refused).toMatchObject({ code: "EPERM", syscall: "rename", path: directory, dest: `${directory}-moved` });
  const original = await lstat(directory!);
  expect(original.isDirectory() && !original.isSymbolicLink()).toBe(true);
  expect(failure).toBeNull();
  expect(installs).toHaveLength(1);
}

type BuiltinRaceSeams = Omit<BuiltinProviderReleaseTestRequest, "archive" | "payload">;
type RemoteRaceSeams = Omit<InstallRemoteProviderRequest, "coordinate" | "confirmedPackageDigest" | "confirmedIndexDigest" | "seams">;

/** Install a builtin release whose race seam swaps a parent, and check the outcome. */
async function expectBuiltinRaceRefusal(
  seams: (outside: string, swap: SwapRecord) => BuiltinRaceSeams,
  refusal: RegExp = /changed|unauthorized/,
): Promise<void> {
  const fixture = providerDistribution();
  const { paths, root } = await racePaths();
  const outside = path.join(root, "outside"); await mkdir(outside);
  const swap: SwapRecord = {};
  await expectRaceOutcome({ swap, outside, paths }, installBuiltinFixture(paths, fixture, seams(outside, swap)), refusal);
}

/** Install a signed remote release whose race seam swaps a parent, and check the outcome. */
async function expectRemoteRaceRefusal(seams: (outside: string, swap: SwapRecord) => RemoteRaceSeams): Promise<void> {
  const fixture = providerDistribution();
  const { paths, root } = await racePaths();
  await addProviderSource(paths, { name: "official", indexUrl: "https://tap.example/index.json", trustedKey: TAP.publicKey });
  await refreshProviderSource(paths, "official", { seams: distributionSeams(fixture) });
  const outside = path.join(root, "outside"); await mkdir(outside);
  const swap: SwapRecord = {};
  await expectRaceOutcome({ swap, outside, paths }, installRemoteProvider(paths, {
    coordinate: COORDINATE, confirmedPackageDigest: String(fixture.envelope.payloadDigest),
    confirmedIndexDigest: canonicalDigest(fixture.index), seams: distributionSeams(fixture),
    ...seams(outside, swap),
  }), /changed|unauthorized/);
}

async function racePaths() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "llmwiki-provider-parent-race-")));
  roots.push(root); await mkdir(path.join(root, "config")); await mkdir(path.join(root, "cache"));
  const paths = await authorizeProviderPathsForTest({
    configRoot: path.join(root, "config"), cacheRoot: path.join(root, "cache"),
    nowForTest: () => new Date("2026-07-17T12:00:00Z"),
  } as never);
  return { paths, root };
}

async function localRaceFixture() {
  const fixture = providerDistribution();
  const { paths, root } = await racePaths();
  const sourceRoot = path.join(root, "source");
  const movedRoot = path.join(root, "source-moved");
  const outsideRoot = path.join(root, "outside-source");
  await mkdir(path.join(sourceRoot, "bin"), { recursive: true });
  await mkdir(path.join(outsideRoot, "bin"), { recursive: true });
  await writeFile(path.join(sourceRoot, "bin/provider"), "provider-bytes");
  await writeFile(path.join(outsideRoot, "bin/provider"), "provider-bytes");
  return { fixture, paths, sourceRoot, movedRoot, outsideRoot };
}

function localRequest(fixture: Awaited<ReturnType<typeof localRaceFixture>>) {
  return {
    sourceRoot: fixture.sourceRoot,
    payload: fixture.fixture.payload,
    confirmedPackageDigest: String(fixture.fixture.envelope.payloadDigest),
  };
}

async function expectLocalRaceRefusal(
  fixture: Awaited<ReturnType<typeof localRaceFixture>>,
  options: LocalProviderSnapshotOptions,
): Promise<void> {
  let reads = 0;
  await expect(installLocalProvider(fixture.paths, {
    ...localRequest(fixture),
    snapshotOptionsForTest: {
      ...options,
      beforeFileReadForTest: async () => { reads += 1; },
    },
  })).rejects.toThrow(/source|directory|changed|escaped/);
  expect(reads).toBe(0);
  expect(Object.keys((await readProviderInstallState(fixture.paths)).installs)).toHaveLength(0);
}

function directoryLinkType(): "junction" | "dir" {
  return process.platform === "win32" ? "junction" : "dir";
}

async function installBuiltinFixture(
  paths: Awaited<ReturnType<typeof racePaths>>["paths"],
  fixture: ReturnType<typeof providerDistribution>,
  options: Omit<BuiltinProviderReleaseTestRequest, "archive" | "payload"> = {},
) {
  const release = await authorizeBuiltinProviderReleaseForTest(paths, {
    payload: fixture.payload, archive: fixture.archive, ...options,
  });
  return installBuiltinProvider(paths, release);
}
