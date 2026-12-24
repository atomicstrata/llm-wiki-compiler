/**
 * @file test/context-eligibility-graph.test.ts
 * @description `retrieval.includeInContext: false` scopes the context GRAPH, not
 * only the ranking pool. Drives the real disk-based context builder over the
 * `notes/seed → hidden/bridge → notes/target` fixture, where only the bridge's
 * type is excluded. Before the fix the bridge was still emitted as a depth-one
 * neighbor and the target was reached through it at depth two.
 *
 * Covers the five acceptance cases of the context eligibility follow-up:
 *   1. the excluded bridge appears in no primary, neighbor or gap, and the target
 *      is not reached through it, at depths one and two;
 *   2. a separate eligible path to the target still reaches it;
 *   3. omitted/true `includeInContext`, and `includeInSearch: false` alone, keep
 *      ordinary relation neighbors;
 *   4. genuine dangling links and relations keep their gap diagnostics;
 *   5. the shared viewer graph is unchanged, a default project's snapshot is
 *      returned as-is, and archived primary warnings are retained.
 */

import { describe, it, beforeEach, afterEach, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { buildContextPack } from "../src/context/build.js";
import { narrowSnapshotToContextPool } from "../src/context/typed-pages.js";
import { loadNonDefaultProfile } from "../src/profile/block.js";
import { buildViewerSnapshot } from "../src/viewer/snapshot.js";
import { appendRelation } from "../src/relations/store.js";
import type { ContextPack } from "../src/context/types.js";
import type { EntityId, ProfilePack } from "../src/profile/types.js";
import { writeMarkdownPage, writeProfileFile } from "./fixtures/profile-fixtures.js";

const PROMPT = "NeedleZebra";
const BRIDGE = "hidden/bridge";
const TARGET = "notes/target";

/** The receipt's profile; `retrieval` overrides the `hidden` type's policy. */
function eligibilityProfile(retrieval?: Record<string, boolean>): ProfilePack {
  return {
    schemaVersion: 1,
    profileId: "context-eligibility",
    entities: {
      notes: { directory: "wiki/notes" },
      hidden: { directory: "wiki/hidden", ...(retrieval ? { retrieval } : {}) },
    },
    relations: {
      related: { from: ["notes", "hidden"], to: ["notes", "hidden"], direction: "directed" },
    },
  } as unknown as ProfilePack;
}

const EXCLUDED = eligibilityProfile({ includeInContext: false });

/** Append one directed `related` relation between two typed IDs. */
async function relate(root: string, profile: ProfilePack, from: string, to: string): Promise<void> {
  await appendRelation(root, profile, { type: "related", from: from as EntityId, to: to as EntityId });
}

/** Write the seed, bridge and target pages plus `seed → bridge → target`. */
async function seedChain(root: string, profile: ProfilePack): Promise<void> {
  await writeProfileFile(root, profile);
  await writeMarkdownPage(root, "wiki/notes", "seed", `---\ntitle: ${PROMPT}\n---\n${PROMPT} seed.`);
  await writeMarkdownPage(root, "wiki/hidden", "bridge", "---\ntitle: Bridge\n---\nBridge body.");
  await writeMarkdownPage(root, "wiki/notes", "target", "---\ntitle: Target\n---\nTarget body.");
  await relate(root, profile, "notes/seed", BRIDGE);
  await relate(root, profile, BRIDGE, TARGET);
}

/** Every ID or message in the pack that could name a page. */
function mentionedIds(pack: ContextPack): string[] {
  return [
    ...pack.primary.map((p) => p.id as string),
    ...pack.neighbors.flatMap((n) => [n.from as string, n.to as string]),
    ...pack.gaps.flatMap((g) => [g.pageId as string, g.message]),
  ];
}

/** Neighbor `to` IDs paired with their distance, e.g. `notes/target@2`. */
function neighborHops(pack: ContextPack): string[] {
  return pack.neighbors.map((n) => `${n.to as string}@${n.distance}`).sort();
}

let root = "";
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "context-eligibility-"));
});
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

describe("case 1 — an excluded typed page supplies no context graph path", () => {
  beforeEach(async () => { await seedChain(root, EXCLUDED); });

  it.each([1, 2])("depth %i: the bridge is absent and the target is unreached", async (depth) => {
    const pack = await buildContextPack({ root, prompt: PROMPT, depth });
    expect(pack.primary.map((p) => p.id as string)).toEqual(["notes/seed"]);
    expect(pack.neighbors).toEqual([]);
    expect(pack.gaps).toEqual([]);
    expect(mentionedIds(pack).some((id) => id.includes(BRIDGE))).toBe(false);
    expect(pack.budget.truncated).toBe(false);
  });
});

describe("case 2 — exclusion does not over-remove other paths", () => {
  it("reaches the target through a separate eligible page", async () => {
    await seedChain(root, EXCLUDED);
    await writeMarkdownPage(root, "wiki/notes", "via", "---\ntitle: Via\n---\nVia body.");
    await relate(root, EXCLUDED, "notes/seed", "notes/via");
    await relate(root, EXCLUDED, "notes/via", TARGET);
    const pack = await buildContextPack({ root, prompt: PROMPT, depth: 2 });
    expect(neighborHops(pack)).toEqual(["notes/target@2", "notes/via@1"]);
    expect(pack.neighbors.find((n) => n.to === TARGET)?.from).toBe("notes/via");
    expect(mentionedIds(pack).some((id) => id.includes(BRIDGE))).toBe(false);
  });
});

describe("case 3 — only an explicit includeInContext:false excludes", () => {
  it.each([
    ["omitted", undefined],
    ["true", { includeInContext: true }],
    ["includeInSearch:false only", { includeInSearch: false }],
  ])("%s keeps the bridge and its second hop", async (_label, retrieval) => {
    await seedChain(root, eligibilityProfile(retrieval));
    const pack = await buildContextPack({ root, prompt: PROMPT, depth: 2 });
    expect(neighborHops(pack)).toEqual([`${BRIDGE}@1`, `${TARGET}@2`]);
    expect(pack.neighbors.every((n) => n.reason === "relation")).toBe(true);
  });
});

describe("case 4 — genuine dangling targets keep their gaps", () => {
  it("reports a dangling relation and link, but never the excluded bridge", async () => {
    await seedChain(root, EXCLUDED);
    await relate(root, EXCLUDED, "notes/seed", "notes/missing");
    await writeMarkdownPage(root, "wiki/concepts", "zebra-notes", `---\ntitle: ${PROMPT} notes\n---\n${PROMPT} see [[Nowhere]].`);
    const pack = await buildContextPack({ root, prompt: PROMPT, depth: 2 });
    const gaps = pack.gaps.map((g) => `${g.code} ${g.pageId as string}`).sort();
    expect(gaps).toEqual(["dangling-link concepts/zebra-notes", "dangling-relation notes/seed"]);
    expect(pack.gaps.find((g) => g.code === "dangling-relation")?.message).toContain("notes/missing");
    expect(pack.neighbors).toEqual([]);
    expect(mentionedIds(pack).some((id) => id.includes(BRIDGE))).toBe(false);
  });
});

describe("case 5 — shared viewer graph and default behaviour are unchanged", () => {
  it("leaves the viewer snapshot's graph intact while scoping the context copy", async () => {
    await seedChain(root, EXCLUDED);
    const snapshot = await buildViewerSnapshot(root);
    const before = structuredClone(snapshot);
    const scoped = narrowSnapshotToContextPool(snapshot, (await loadNonDefaultProfile(root)) ?? null);
    expect(snapshot).toEqual(before);
    expect(snapshot.graph.nodes.map((n) => n.id as string)).toContain(BRIDGE);
    const touchesBridge = (e: { source: unknown; target: unknown }) => e.source === BRIDGE || e.target === BRIDGE;
    expect(snapshot.graph.edges.filter(touchesBridge)).toHaveLength(2);
    expect(scoped.graph.nodes.map((n) => n.id as string)).not.toContain(BRIDGE);
    expect(scoped.graph.edges.filter(touchesBridge)).toEqual([]);
    expect(scoped.graph.nodes).toHaveLength(snapshot.graph.nodes.length - 1);
  });

  it.each([
    ["a default project", null],
    ["a profile that excludes nothing", eligibilityProfile()],
  ])("returns the snapshot object itself for %s", async (_label, profile) => {
    if (profile) await seedChain(root, profile);
    await writeMarkdownPage(root, "wiki/concepts", "alpha", "---\ntitle: Alpha\n---\nSee [[Beta]] and [[Nowhere]].");
    await writeMarkdownPage(root, "wiki/concepts", "beta", "---\ntitle: Beta\n---\nBeta body.");
    const snapshot = await buildViewerSnapshot(root);
    expect(narrowSnapshotToContextPool(snapshot, (await loadNonDefaultProfile(root)) ?? null)).toBe(snapshot);
  });

  it("keeps the archived-page warning on a primary while exclusion is active", async () => {
    await seedChain(root, EXCLUDED);
    await writeMarkdownPage(root, "wiki/concepts", "old-yak", "---\ntitle: ArchivedYak\narchived: true\n---\nArchivedYak body.");
    const pack = await buildContextPack({ root, prompt: "ArchivedYak", depth: 2 });
    const primary = pack.primary.find((p) => p.id === "concepts/old-yak");
    expect(primary?.archived).toBe(true);
    expect(primary?.warnings.map((w) => w.code)).toContain("archived-page");
  });
});
