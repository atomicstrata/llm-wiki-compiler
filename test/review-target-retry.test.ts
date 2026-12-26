/**
 * Retrying an approval whose page was written but whose finalize failed, and
 * proposals staged by an earlier release that carry no recorded page.
 */
import { describe, it, expect, vi, beforeEach } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates } from "../src/compiler/candidates.js";
import reviewRejectCommand from "../src/commands/review-reject.js";
import * as finalizer from "../src/commands/review-finalize.js";
import * as indexgen from "../src/compiler/indexgen.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { stageBatchCandidate, useQuietBatchTests } from "./fixtures/review-batch.js";
import { approveVia, conceptPage, stubProvider } from "./fixtures/review-target-approve.js";

const ctx = useCompileProject({ dirSuffix: "review-target-retry", sourceContent: "# Sample\n\nAlpha mentions Beta." });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const BETA = "---\ntitle: Beta\n---\nBeta text.\n";

/** Stage a forced proposal for a new Alpha whose body names the live Beta page, so finalize links it. */
async function stageAlphaNamingBeta(): Promise<string> {
  await writeFile(conceptPage(ctx.dir, "beta"), BETA);
  stubProvider([{ concept: "Alpha", confidence: 0.9 }], "Generated page body that mentions Beta in prose.");
  return (await compileAndReport(ctx.dir, { review: true })).candidates![0]!;
}

/** Approve, tolerating the injected failure that interrupts it after the page is written. */
async function approveInterrupted(id: string): Promise<void> {
  await approveVia(ctx.dir, "single", id).catch(() => false);
  process.exitCode = 0;
}

describe("retrying an interrupted approval", () => {
  it("completes when finalize failed before any link edit, because the page is exactly what was written", async () => {
    const id = await stageAlphaNamingBeta();
    vi.spyOn(finalizer, "finalizeReviewApprovals").mockRejectedValueOnce(new Error("injected finalize failure"));
    await approveInterrupted(id);
    expect((await listCandidates(ctx.dir)).map(c => c.id)).toEqual([id]);
    expect(await approveVia(ctx.dir, "single", id)).toBe(true);
    expect(await listCandidates(ctx.dir)).toEqual([]);
  });

  it("refuses with a way out when finalize failed after link edits changed the written page", async () => {
    const id = await stageAlphaNamingBeta();
    vi.spyOn(indexgen, "generateIndex").mockRejectedValueOnce(new Error("injected index failure"));
    await approveInterrupted(id);
    expect(await readFile(conceptPage(ctx.dir, "alpha"), "utf8")).toContain("[[beta|Beta]]");
    const log = vi.spyOn(console, "log");
    expect(await approveVia(ctx.dir, "single", id)).toBe(false);
    expect(log.mock.calls.flat().join("\n")).toContain("reject");
    const cwd = process.cwd();
    process.chdir(ctx.dir);
    try { await reviewRejectCommand(id); } finally { process.chdir(cwd); }
    expect(await listCandidates(ctx.dir)).toEqual([]);
    expect(await readFile(conceptPage(ctx.dir, "alpha"), "utf8")).toContain("[[beta|Beta]]");
  });
});

describe("proposals staged by an earlier release", () => {
  it.each(["single", "batch"] as const)("record no page and still approve over an edited page via %s", async via => {
    const page = conceptPage(ctx.dir, "legacy");
    await writeFile(page, "---\ntitle: legacy\n---\nEdited since.\n");
    const candidate = await stageBatchCandidate(ctx.dir, "legacy");
    expect(candidate.expectedTargetHash).toBeUndefined();
    expect(candidate.expectTargetAbsent).toBeUndefined();
    expect(await approveVia(ctx.dir, via, candidate.id)).toBe(true);
    expect(await readFile(page, "utf8")).toContain("Body for legacy.");
  });
});
