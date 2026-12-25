/**
 * How a stale review proposal (its page was edited after staging) meets the two
 * compile controls that also decide what runs: a requested source rebuild must
 * not write over the edit, and a dry run must plan what the compile then does.
 */
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { compileDryRun } from "../src/compiler/compile-dry-run.js";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates } from "../src/compiler/candidates.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";
import { conceptPage, stubProvider } from "./fixtures/review-target-approve.js";

const ctx = useCompileProject({ dirSuffix: "review-target-rebuild", sourceContent: "# Sample\n\nAlpha is described here." });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const ORIGINAL = "---\ntitle: Alpha\n---\nOriginal text.\n";
const EDITED = "---\ntitle: Alpha\n---\nAn edit made after the proposal.\n";
const REVIEW = { review: true };
const page = () => conceptPage(ctx.dir, "alpha");

/** A forced-review proposal for alpha against the original page. */
async function stageProposal() {
  await writeFile(page(), ORIGINAL);
  stubProvider([{ concept: "Alpha", confidence: 0.9 }]);
  await compileAndReport(ctx.dir, REVIEW);
  expect(await listCandidates(ctx.dir)).toHaveLength(1);
}

const plannedExtractions = async (options: { review?: boolean }) => (await compileDryRun(ctx.dir, options)).counts.toExtract;

describe("a dry run and a pending proposal", () => {
  it("plans nothing under --review while the proposal still matches its page", async () => {
    await stageProposal();
    expect(await plannedExtractions(REVIEW)).toBe(0);
    expect((await compileAndReport(ctx.dir, REVIEW)).compiled).toBe(0);
  });

  it("plans the re-proposal that --review makes once the page was edited", async () => {
    await stageProposal();
    await writeFile(page(), EDITED);
    expect(await plannedExtractions(REVIEW)).toBe(1);
    expect((await compileAndReport(ctx.dir, REVIEW)).compiled).toBe(1);
    expect(await readFile(page(), "utf8")).toBe(EDITED);
  });
});

describe("a requested source rebuild and a stale proposal", () => {
  it("holds the rebuilt page for review instead of writing over the edit", async () => {
    await stageProposal();
    await writeFile(page(), EDITED);
    const [staged] = await listCandidates(ctx.dir);
    vi.restoreAllMocks();
    stubProvider([{ concept: "Alpha", confidence: 0.9 }]);
    const result = await compileAndReport(ctx.dir, { rebuildSources: ["sample.md"] });
    expect(result.candidates).toEqual([staged!.id]);
    expect(await readFile(page(), "utf8")).toBe(EDITED);
    expect((await listCandidates(ctx.dir)).map(({ id, unresolvedEdit }) => ({ id, unresolvedEdit }))).toEqual([{ id: staged!.id, unresolvedEdit: true }]);
  });
});
