/**
 * The tool's own link edits must not make a pending proposal stale, while a person's
 * edit, made before or after them, still must. Real compile, real approval.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates } from "../src/compiler/candidates.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { sha256Text } from "../src/connectors/hash.js";
import { stageBatchCandidate, useQuietBatchTests } from "./fixtures/review-batch.js";
import { approveVia, conceptPage, holdLowConfidence, stubProvider, type Via } from "./fixtures/review-target-approve.js";

const ctx = useCompileProject({ dirSuffix: "review-target-links", sourceContent: "# Sample\n\nAlpha and Beta are related." });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const BETA = "---\ntitle: Beta\n---\nBeta relates to Alpha here.\n";
const BETA_EDITED = "---\ntitle: Beta\n---\nBeta relates to Alpha here, edited by a person.\n";
const BETA_HAND_LINKED = "---\ntitle: Beta\n---\nBeta relates to [[alpha|Alpha]] here.\n";
const beta = () => conceptPage(ctx.dir, "beta");

/** Stage proposals for a new Alpha and an update to the live Beta; returns candidate ids by slug. */
async function stageAlphaAndBeta(): Promise<Record<string, string>> {
  await writeFile(beta(), BETA);
  stubProvider([{ concept: "Alpha", confidence: 0.9 }, { concept: "Beta", confidence: 0.9 }]);
  await compileAndReport(ctx.dir, { review: true });
  return Object.fromEntries((await listCandidates(ctx.dir)).map(c => [c.slug, c.id]));
}

describe.each(["single", "batch"] as Via[])("approved via %s", via => {
  const approve = (id: string) => approveVia(ctx.dir, via, id);

  it("approving a new page leaves a proposal for a page that mentions it approvable", async () => {
    const ids = await stageAlphaAndBeta();
    expect(await approve(ids.alpha!)).toBe(true);
    expect(await readFile(beta(), "utf8")).toContain("[[alpha|Alpha]]");
    expect((await listCandidates(ctx.dir))[0]?.unresolvedEdit).toBeUndefined();
    expect(await approve(ids.beta!)).toBe(true);
    expect(await readFile(beta(), "utf8")).toContain("Generated page body");
  });

  it("refuses a person's edit made before the tool's link edit", async () => {
    const ids = await stageAlphaAndBeta();
    await writeFile(beta(), BETA_EDITED);
    expect(await approve(ids.alpha!)).toBe(true);
    const afterLinks = await readFile(beta(), "utf8");
    expect(afterLinks).toContain("edited by a person");
    expect(await approve(ids.beta!)).toBe(false);
    expect(await readFile(beta(), "utf8")).toBe(afterLinks);
  });

  it("refuses a person's edit made after the tool's link edit", async () => {
    const ids = await stageAlphaAndBeta();
    expect(await approve(ids.alpha!)).toBe(true);
    const linked = await readFile(beta(), "utf8");
    await writeFile(beta(), `${linked}A late edit.\n`);
    expect(await approve(ids.beta!)).toBe(false);
    expect(await readFile(beta(), "utf8")).toContain("A late edit.");
  });

  it("refuses an edit that only adds the link by hand", async () => {
    const ids = await stageAlphaAndBeta();
    await writeFile(beta(), BETA_HAND_LINKED);
    expect(await approve(ids.alpha!)).toBe(true);
    expect(await approve(ids.beta!)).toBe(false);
    expect(await readFile(beta(), "utf8")).toBe(BETA_HAND_LINKED);
  });
});

describe.each(["single", "batch"] as Via[])("a proposal that changes nothing, approved via %s", via => {
  it("is cleared after finalizing links its page, and a proposal for another linked page follows the link", async () => {
    const gamma = conceptPage(ctx.dir, "gamma");
    const gammaText = "---\ntitle: Gamma\n---\nGamma relates to Beta here.\n";
    await writeFile(conceptPage(ctx.dir, "alpha"), "---\ntitle: Alpha\n---\nAlpha text.\n");
    await writeFile(beta(), BETA);
    await writeFile(gamma, gammaText);
    const unchanged = await stageBatchCandidate(ctx.dir, "beta", { title: "Beta", body: BETA, expectedTargetHash: sha256Text(BETA) });
    const other = await stageBatchCandidate(ctx.dir, "gamma", { title: "Gamma", expectedTargetHash: sha256Text(gammaText) });

    expect(await approveVia(ctx.dir, via, unchanged.id)).toBe(true);

    expect(await readFile(beta(), "utf8")).toContain("[[alpha|Alpha]]");
    const linkedGamma = await readFile(gamma, "utf8");
    expect(linkedGamma).toContain("[[beta|Beta]]");
    const pending = await listCandidates(ctx.dir);
    expect(pending.map(c => [c.id, c.expectedTargetHash])).toEqual([[other.id, sha256Text(linkedGamma)]]);
  });
});

describe("compile's own link edits", () => {
  it("leave a held proposal for a linked live page approvable", async () => {
    await writeFile(beta(), BETA);
    await holdLowConfidence(ctx.dir);
    stubProvider([{ concept: "Alpha", confidence: 0.9 }, { concept: "Beta", confidence: 0.2 }]);
    const result = await compileAndReport(ctx.dir, {});
    expect(result.review?.held.map(c => c.slug)).toEqual(["beta"]);
    expect(await readFile(beta(), "utf8")).toContain("[[alpha|Alpha]]");
    expect(await approveVia(ctx.dir, "single", result.candidates![0]!)).toBe(true);
  });
});
