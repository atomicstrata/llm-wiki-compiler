/**
 * The pin a pending proposal records follows the tool's own link edits by the exact
 * bytes the tool committed, and the staleness of one source's proposals does not
 * depend on listing order.
 */
import { describe, it, expect, vi } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { observePagesBefore, rebindPendingTargets } from "../src/compiler/candidate-target-rebind.js";
import { applyCompilePageWritesWithIdsLocked } from "../src/compiler/compile-write-ids.js";
import { pendingSourceStatesFrom } from "../src/compiler/compile-access.js";
import { readCandidate } from "../src/compiler/candidates.js";
import * as selection from "../src/compiler/candidate-selection.js";
import { targetUnchangedSincePropose } from "../src/review/target-precondition.js";
import { diskCompileAccess } from "../src/compiler/compile-access.js";
import { makeNonRegularLeaf, NON_REGULAR_LEAF } from "./fixtures/fifo.js";
import { sha256Text } from "../src/connectors/hash.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { stageBatchCandidate, useQuietBatchTests } from "./fixtures/review-batch.js";

const root = useTempRoot();
useQuietBatchTests();
const OLD = "---\ntitle: Beta\n---\nOld text.\n";
const TOOL = "---\ntitle: Beta\n---\nOld text with [[alpha|Alpha]].\n";
const PERSON = "---\ntitle: Beta\n---\nA person saved this just after the tool wrote.\n";
const write = { namespace: "concepts", slug: "beta", body: TOOL } as const;
const pagePath = () => path.join(root.dir, "wiki/concepts/beta.md");

async function stagePinnedBeta() {
  await mkdir(path.dirname(pagePath()), { recursive: true });
  await writeFile(pagePath(), OLD);
  return stageBatchCandidate(root.dir, "beta", { expectedTargetHash: sha256Text(OLD) });
}

describe("rebinding a pending pin", () => {
  it("moves the pin to the bytes the tool committed, not to a page a person saved afterwards", async () => {
    const candidate = await stagePinnedBeta();
    const before = await observePagesBefore(root.dir, [write]);
    await writeFile(pagePath(), PERSON);
    await rebindPendingTargets(root.dir, [write], before);
    expect((await readCandidate(root.dir, candidate.id))?.expectedTargetHash).toBe(sha256Text(TOOL));
  });

  it("leaves a pin alone when the tool replaced text the proposal was not pinned to", async () => {
    const candidate = await stagePinnedBeta();
    await writeFile(pagePath(), PERSON);
    const before = await observePagesBefore(root.dir, [write]);
    await rebindPendingTargets(root.dir, [write], before);
    expect((await readCandidate(root.dir, candidate.id))?.expectedTargetHash).toBe(sha256Text(OLD));
  });

  it("warns and still finishes the page write when the candidate store cannot be read", async () => {
    await stagePinnedBeta();
    vi.spyOn(selection, "selectReadableCandidateEntriesForMutation").mockRejectedValueOnce(new Error("store unreadable"));
    const log = vi.spyOn(console, "log");
    expect(await applyCompilePageWritesWithIdsLocked(root.dir, [write])).toEqual(["concepts/beta"]);
    expect(await readFile(pagePath(), "utf8")).toBe(TOOL);
    expect(log.mock.calls.flat().join("\n")).toContain("Could not update pending proposals");
  });
});

describe("pending source states with several proposals for one source", () => {
  const fresh = { sourceStates: { "a.md": { hash: "h", concepts: [], compiledAt: "" } } };
  const stale = { ...fresh, slug: "stale" };
  it.each([[[fresh, stale]], [[stale, fresh]]])("treats the source as stale in either listing order", async list => {
    const states = await pendingSourceStatesFrom(async () => list, async candidate => candidate === stale);
    expect(states.get("a.md")?.stale).toBe(true);
  });

  it("does not mark a source stale when no proposal is", async () => {
    const states = await pendingSourceStatesFrom(async () => [fresh], async () => false);
    expect(states.get("a.md")?.stale).toBeUndefined();
  });
});

describe(`a ${NON_REGULAR_LEAF} where a page should be`, () => {
  async function plantLeaf(): Promise<void> {
    await mkdir(path.dirname(pagePath()), { recursive: true });
    await makeNonRegularLeaf(pagePath());
  }

  it("is stale for approval rather than read", async () => {
    await plantLeaf();
    const candidate = await stageBatchCandidate(root.dir, "beta", { expectedTargetHash: sha256Text(OLD) });
    expect(await targetUnchangedSincePropose(root.dir, candidate)).toBe(false);
  });

  it("does not stop an unrelated compile from listing pending sources, and a proposal naming no source is never read", async () => {
    await plantLeaf();
    await stageBatchCandidate(root.dir, "beta", { expectedTargetHash: sha256Text(OLD) });
    expect((await diskCompileAccess(root.dir).pendingSourceStates()).size).toBe(0);
  });

  it("is not read, nor moved, by the tool's link edit", async () => {
    await plantLeaf();
    const before = await observePagesBefore(root.dir, [write]);
    expect(before.get("wiki/concepts/beta.md")).toBeNull();
  });
});

describe("the unresolved-edit marker", () => {
  it("survives the hash move", async () => {
    const candidate = await stageBatchCandidate(root.dir, "beta", { expectedTargetHash: sha256Text(OLD), unresolvedEdit: true });
    await mkdir(path.dirname(pagePath()), { recursive: true });
    await writeFile(pagePath(), OLD);
    await rebindPendingTargets(root.dir, [write], await observePagesBefore(root.dir, [write]));
    expect((await readCandidate(root.dir, candidate.id))?.unresolvedEdit).toBe(true);
  });

  it.each([["a string", "no"], ["false", false], ["null", null]])("is read as set when stored malformed (%s), never cleared", async (_label, malformed) => {
    const candidate = await stageBatchCandidate(root.dir, "beta", { unresolvedEdit: true });
    const file = path.join(root.dir, ".llmwiki/candidates", `${candidate.id}.json`);
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), unresolvedEdit: malformed }));
    expect((await readCandidate(root.dir, candidate.id))?.unresolvedEdit).toBe(true);
  });
});
