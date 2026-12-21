/**
 * @file test/capability-providers/grant-store-strict-unsupported.test.ts
 * @description The strict operator writers (grant and credential registry) must refuse with the typed
 * unsupported-durability error where no strict mechanism exists, before anything is published and with the
 * provider lock released. That unavailability is injected (flags missing on a non-Windows platform), so it holds
 * on every host including native Windows; a control checks the real runtime publishes where it can.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { createCredentialRegistry, readCredentialRegistryState, writeOperatorCredentialRegistry } from "../../src/capability-providers/authority/credentials.js";
import { operatorGrantRequestDigest, projectGrantScopeDigest, writeOperatorGrant } from "../../src/capability-providers/authority/grants-resolve.js";
import { readProviderGrantState } from "../../src/capability-providers/authority/grants-store.js";
import { parseBrokerId } from "../../src/capability-providers/ids.js";
import { expectStrictWriterRefused } from "../fixtures/provider-authority-support.js";
import { missingFlagsFs, runtimeSupportsStrictDurability, setNoFollowFlagsMissing } from "../fixtures/missing-nofollow-flags.js";
import { installResolutionFixture, removeResolutionFixture, type ResolutionFixture } from "./resolution-fixture.js";

vi.mock("node:fs", () => missingFlagsFs());

let fixture: ResolutionFixture;
beforeEach(async () => { fixture = await installResolutionFixture(); setNoFollowFlagsMissing(true); });
afterEach(async () => { setNoFollowFlagsMissing(false); await removeResolutionFixture(fixture); });

const handle = () => ({ schemaVersion: 1 as const, handleId: "credential-one", slotId: "api-token",
  source: { kind: "environment" as const, variable: "LLMWIKI_TEST_STRICT_SECRET" }, allowedBrokerIds: [parseBrokerId("host-broker")] });

async function grantRequest() {
  const projectRoot = fixture.root;
  const grant = { schemaVersion: 1 as const, authority: [], bounds: Object.fromEntries([
    "structuredInputBytes", "materializedInputFiles", "materializedInputBytes", "scratchFiles", "scratchBytes",
    "outputFiles", "outputBytes", "custodyScanBytes", "custodyWallTimeMs", "protocolFrames", "protocolBytes",
    "brokerRequests", "mutatingEffects", "wallTimeMs", "cpuTimeMs", "memoryBytes", "processCount",
  ].map((key) => [key, 1])) as never };
  const confirmation = operatorGrantRequestDigest(fixture.pin, grant, await projectGrantScopeDigest(projectRoot));
  return { grantId: "grant-one", projectRoot, providerPin: fixture.pin, grant,
    confirmedGrantRequestDigest: confirmation, createdAt: "2026-07-18T12:00:00.000Z" };
}

describe("strict operator writers without no-follow directory support", () => {
  it("refuses the grant writer before publication and releases the lock", async () => {
    await expectStrictWriterRefused(fixture.paths, writeOperatorGrant(fixture.paths, await grantRequest()), "provider-grants.json");
    await expect(readProviderGrantState(fixture.paths)).resolves.toEqual({ kind: "absent" });
  });

  it("refuses the credential registry writer before publication and releases the lock", async () => {
    await expectStrictWriterRefused(
      fixture.paths, writeOperatorCredentialRegistry(fixture.paths, createCredentialRegistry([handle()])), "provider-credentials-v1.json",
    );
    await expect(readCredentialRegistryState(fixture.paths)).resolves.toEqual({ kind: "absent" });
  });

  it("control: the real runtime publishes where it supports strict durability, and refuses typed where it does not", async () => {
    setNoFollowFlagsMissing(false); // the real runtime again
    const writeGrant = async () => writeOperatorGrant(fixture.paths, await grantRequest());
    const writeCredentials = () => writeOperatorCredentialRegistry(fixture.paths, createCredentialRegistry([handle()]));
    if (!runtimeSupportsStrictDurability) {
      await expectStrictWriterRefused(fixture.paths, writeGrant(), "provider-grants.json");
      await expectStrictWriterRefused(fixture.paths, writeCredentials(), "provider-credentials-v1.json");
      return;
    }
    await writeGrant();
    await writeCredentials();
    expect((await readProviderGrantState(fixture.paths)).kind).toBe("ok");
    expect((await readCredentialRegistryState(fixture.paths)).kind).toBe("ok");
    await lstat(path.join(fixture.paths.configRoot, "provider-grants.json"));
  });
});
