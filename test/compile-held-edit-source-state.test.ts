/**
 * A plain compile, with no review policy, still stages a proposal when a person
 * edited the page an earlier proposal was made against. That proposal must carry
 * the same source record as any other: without it, approval cannot say which
 * source the page came from, and later compiles neither rebuild nor retire it.
 * The source is changed inside the mocked model call, so no timing is involved.
 */
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates } from "../src/compiler/candidates.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { readState } from "../src/utils/state.js";
import { useReconciliationProject } from "./fixtures/reconciliation-project.js";
import { approveVia, conceptPage } from "./fixtures/review-target-approve.js";

const FIRST = "# Sample\n\nFirst evidence about the topic.";
const SECOND = "# Sample\n\nSecond evidence about the topic.";
const DURING = "# Sample\n\nThird evidence, saved during extraction.";
const LIVE_PAGE = "---\ntitle: Topic\n---\nOriginal page.\n";
const EDITED_PAGE = "---\ntitle: Topic\n---\nA person's edit.\n";
const ctx = useReconciliationProject({ dirSuffix: "held-edit-source-state", sourceContent: FIRST });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sourcePath = () => path.join(ctx.dir, "sources/sample.md");
const page = () => conceptPage(ctx.dir, "topic");
const sourceState = async () => (await readState(ctx.dir)).sources["sample.md"];

/** Answer every extraction with one concept, running `duringCall` inside the first model call. */
function mockProvider(duringCall: () => void = () => {}) {
  let pending: (() => void) | undefined = duringCall;
  const toolCall = vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(async () => {
    pending?.();
    pending = undefined;
    return JSON.stringify({ concepts: [{ concept: "Topic", summary: "A topic.", is_new: true, confidence: 0.9 }] });
  });
  vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue("Topic body.\n");
  return toolCall;
}

/** A forced proposal, a person's edit of its live page, then a changed source for a plain compile to pick up. */
beforeEach(async () => {
  await writeFile(page(), LIVE_PAGE);
  mockProvider();
  await compileAndReport(ctx.dir, { review: true });
  await writeFile(page(), EDITED_PAGE);
  await writeFile(sourcePath(), SECOND);
});

describe("a plain compile that holds a page over a person's edit", () => {
  it("records the extracted source, so approval keeps ownership and a newer save is recompiled", async () => {
    const toolCall = mockProvider(() => writeFileSync(sourcePath(), DURING));
    expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
    const [held] = await listCandidates(ctx.dir);
    expect(await readFile(page(), "utf8")).toBe(EDITED_PAGE);
    expect(held?.sourceStates?.["sample.md"]).toMatchObject({ hash: sha(SECOND), concepts: ["topic"] });

    expect(await approveVia(ctx.dir, "single", held!.id)).toBe(true);
    expect(await sourceState()).toMatchObject({ hash: sha(SECOND), concepts: ["topic"] });

    toolCall.mockClear();
    await compileAndReport(ctx.dir);
    expect(toolCall).toHaveBeenCalledTimes(1);
    expect((await sourceState())?.hash).toBe(sha(DURING));
  });

  it.each([
    ["deleted", () => rmSync(sourcePath())],
    ["unreadable", () => { rmSync(sourcePath()); mkdirSync(sourcePath()); }],
  ] as Array<[string, () => void]>)("stops and leaves everything as it was when the source is %s during extraction", async (_name, remove) => {
    const [before] = await listCandidates(ctx.dir);
    const stateBefore = await sourceState();
    mockProvider(remove);
    await expect(compileAndReport(ctx.dir)).rejects.toThrow();
    expect(await listCandidates(ctx.dir)).toEqual([before!]);
    expect(await sourceState()).toEqual(stateBefore as never);
    expect(await readFile(page(), "utf8")).toBe(EDITED_PAGE);
  });

  it("keeps another page's pending proposal when a missing source stops the run", async () => {
    // "alpha" sorts and generates before "topic" and would go live, which discards its own proposal.
    const other = path.join(ctx.dir, "sources/alpha.md");
    await writeFile(other, "# Alpha\n\nAlpha evidence.");
    const conceptFor = (system: string) => (system.includes("Alpha evidence") ? "Alpha" : "Topic");
    const answer = (duringTopic: () => void) => vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(async (system) => {
      const concept = conceptFor(system);
      if (concept === "Topic") duringTopic();
      return JSON.stringify({ concepts: [{ concept, summary: `${concept}.`, is_new: true, confidence: 0.9 }] });
    });
    answer(() => {});
    await compileAndReport(ctx.dir, { review: true });
    const before = await listCandidates(ctx.dir);
    expect(before.map((candidate) => candidate.slug).sort()).toEqual(["alpha", "topic"]);

    await writeFile(other, "# Alpha\n\nAlpha evidence, changed.");
    await writeFile(sourcePath(), DURING);
    answer(() => rmSync(sourcePath()));
    await expect(compileAndReport(ctx.dir, { concurrency: 1 })).rejects.toThrow();
    expect(await listCandidates(ctx.dir)).toEqual(before);
  });
});
