/**
 * @file test/fixtures/disputing-proposals.ts
 * @description Stages, through the real compile in review mode, proposal A (a new
 * Alpha page whose frontmatter names live page Beta as disputed) and proposal B (an
 * update to the live Beta page). Offline and deterministic.
 */
import { writeFile } from "node:fs/promises";
import { compileAndReport } from "../../src/compiler/index.js";
import { listCandidates } from "../../src/compiler/candidates.js";
import { AnthropicProvider } from "../../src/providers/anthropic.js";
import { vi } from "bun:test";
import { conceptPage, stubProvider } from "./review-target-approve.js";

export const BETA = "---\ntitle: Beta\n---\nBeta relates to Alpha here.\n";

/** Stage A and B in `root`; returns candidate ids by slug. */
export async function stageDisputingAlphaAndBetaUpdate(root: string): Promise<Record<string, string>> {
  await writeFile(conceptPage(root, "beta"), BETA);
  stubProvider([{ concept: "Alpha", confidence: 0.9 }, { concept: "Beta", confidence: 0.9 }]);
  const contradicted_by = [{ slug: "beta", reason: "Describes Beta differently." }];
  const shared = { confidence: 0.9, is_new: true };
  const concepts = [
    { concept: "Alpha", summary: "Alpha summary.", ...shared, contradicted_by },
    { concept: "Beta", summary: "Beta summary.", ...shared },
  ];
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockResolvedValue(JSON.stringify({ concepts }));
  await compileAndReport(root, { review: true });
  return Object.fromEntries((await listCandidates(root)).map(c => [c.slug, c.id]));
}
