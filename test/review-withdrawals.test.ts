/**
 * Review proposals must neither publish incomplete shared evidence nor
 * consume pending reconciliation. Exercise real on-disk approval, followed
 * by a live compile without another source edit.
 */
import { expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates } from "../src/compiler/candidate-read.js";
import { parseFrontmatter } from "../src/utils/markdown.js";
import { readState } from "../src/utils/state.js";
import { mockReconciliationProvider, useReconciliationProject } from "./fixtures/reconciliation-project.js";
import { approveBatch } from "./fixtures/review-batch.js";

const ctx = useReconciliationProject({ dirSuffix: "review-withdrawals" });

/** Supply only the model output; ownership and hashes come from the compiler. */
function answer(names: string[], withdrawn_slugs: string[] = []) {
  return JSON.stringify({ concepts: names.map(concept => ({ concept, summary: concept, is_new: true })), withdrawn_slugs });
}

/** The old page must survive proposal and approval until a live compile. */
async function oldPage() {
  return parseFrontmatter(await readFile(path.join(ctx.dir, "wiki/concepts/old.md"), "utf8")).meta;
}

it("approval leaves a sole-owner withdrawal pending for the next live compile", async () => {
  const model = mockReconciliationProvider();
  model.complete.mockResolvedValue("Evidence.");
  model.toolCall.mockResolvedValueOnce(answer(["Old"])).mockResolvedValue(answer(["New"], ["old"]));
  await compileAndReport(ctx.dir);
  await writeFile(path.join(ctx.dir, "sources/sample.md"), "Now only New.");
  const review = await compileAndReport(ctx.dir, { review: true });
  expect(review.errors).toEqual([]);
  expect(review.candidates).toHaveLength(1);
  expect((await approveBatch(ctx.dir, review.candidates![0])).status).toBe("completed");
  expect((await oldPage()).orphaned).not.toBe(true);
  expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
  expect((await oldPage()).orphaned).toBe(true);
  expect((await readState(ctx.dir)).sources["sample.md"].concepts).toEqual(["new"]);
  expect((await compileAndReport(ctx.dir)).compiled).toBe(0);
});

it("approving siblings separately never consumes a pending withdrawal", async () => {
  const model = mockReconciliationProvider();
  model.complete.mockResolvedValue("Evidence.");
  model.toolCall.mockResolvedValueOnce(answer(["Old"])).mockResolvedValue(answer(["New", "Sibling"], ["old"]));
  await compileAndReport(ctx.dir);
  await writeFile(path.join(ctx.dir, "sources/sample.md"), "Now New and Sibling.");
  const review = await compileAndReport(ctx.dir, { review: true });
  expect(review.candidates).toHaveLength(2);
  for (const id of review.candidates!) {
    expect((await approveBatch(ctx.dir, id)).status).toBe("completed");
    const entry = (await readState(ctx.dir)).sources["sample.md"];
    expect(entry.hash).toBe("");
    expect(entry.concepts).toContain("old");
  }
  expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
  expect((await oldPage()).orphaned).toBe(true);
});

it("does not offer a shared candidate without a failed owner, but still offers independent pages", async () => {
  const model = mockReconciliationProvider();
  model.complete.mockResolvedValue("Evidence.");
  await writeFile(path.join(ctx.dir, "sources/other.md"), "Other evidence.");
  model.toolCall.mockImplementation(async system => {
    const source = system.split("--- SOURCE DOCUMENT ---")[1];
    if (source.includes("Other evidence")) return answer(["Shared", "Other"]);
    return source.includes("Edited") ? answer(["Shared"]) : answer(["Shared", "Old"]);
  });
  await compileAndReport(ctx.dir);
  const before = await readState(ctx.dir);
  await writeFile(path.join(ctx.dir, "sources/sample.md"), "Edited, still supports both.");
  const review = await compileAndReport(ctx.dir, { review: true });
  expect(review.errors.length).toBeGreaterThan(0);
  expect((await listCandidates(ctx.dir)).map(c => c.slug)).toEqual(["other"]);
  expect(await readState(ctx.dir)).toEqual(before);
});
