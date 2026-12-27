/**
 * Proposal A disputes live page P while a second pending proposal B targets P.
 * Approving A reports P as still live and disputed; whether B can then be approved
 * is decided only by the target precondition: the tool's own link edit leaves it
 * approvable, a person's edit refuses it and keeps P. Real compile and approval.
 */
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { listCandidates } from "../src/compiler/candidates.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";
import { approveVia, conceptPage } from "./fixtures/review-target-approve.js";
import { BETA, stageDisputingAlphaAndBetaUpdate } from "./fixtures/disputing-proposals.js";

const ctx = useCompileProject({ dirSuffix: "conflicts-pending-target", sourceContent: "# Sample\n\nAlpha and Beta are related." });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const BETA_EDITED = "---\ntitle: Beta\n---\nBeta relates to Alpha here, edited by a person.\n";
const beta = () => conceptPage(ctx.dir, "beta");

/** Approve A and return what it printed. */
async function approveAlpha(id: string): Promise<string> {
  const log = vi.spyOn(console, "log");
  log.mockClear();
  expect(await approveVia(ctx.dir, "single", id)).toBe(true);
  return log.mock.calls.flat().join("\n");
}

describe("approving a proposal that disputes a page another pending proposal targets", () => {
  it("reports the page as still live and disputed, and lets the other proposal be approved after the tool's link edit", async () => {
    const ids = await stageDisputingAlphaAndBetaUpdate(ctx.dir);
    expect(await approveAlpha(ids.alpha!)).toContain("Still live and disputed: beta");
    expect(await readFile(beta(), "utf8")).toContain("[[alpha|Alpha]]");
    expect(await approveVia(ctx.dir, "single", ids.beta!)).toBe(true);
    expect(await readFile(beta(), "utf8")).toContain("Generated page body");
  });

  it("refuses the other proposal and keeps the page when a person edited it", async () => {
    const ids = await stageDisputingAlphaAndBetaUpdate(ctx.dir);
    await writeFile(beta(), BETA_EDITED);
    expect(await approveAlpha(ids.alpha!)).toContain("Still live and disputed: beta");
    const kept = await readFile(beta(), "utf8");
    expect(kept).toContain("edited by a person");
    expect(await approveVia(ctx.dir, "single", ids.beta!)).toBe(false);
    expect(await readFile(beta(), "utf8")).toBe(kept);
    expect((await listCandidates(ctx.dir)).map(c => c.slug)).toEqual(["beta"]);
  });
});
