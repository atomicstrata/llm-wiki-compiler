/**
 * Shared helpers for tests that stage real compile proposals and approve them
 * through the real single and batch commands against a temporary project.
 */
import { vi } from "bun:test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import reviewApproveCommand from "../../src/commands/review-approve.js";
import { AnthropicProvider } from "../../src/providers/anthropic.js";
import { CONCEPTS_DIR } from "../../src/utils/constants.js";
import { approveBatch } from "./review-batch.js";

export type Via = "single" | "batch";
export interface StubConcept { concept: string; confidence: number }
export const PAGE_BODY = "Generated page body with enough content to be valid.";

/** Stub extraction (the given concepts) and page generation; offline and deterministic. */
export function stubProvider(concepts: StubConcept[], pageBody = PAGE_BODY): void {
  const extraction = JSON.stringify({ concepts: concepts.map(c => ({ ...c, summary: `${c.concept} summary.`, is_new: true })) });
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockResolvedValue(extraction);
  vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue(pageBody);
}

/** Hold low-confidence pages for review under the project's policy. */
export async function holdLowConfidence(root: string): Promise<void> {
  await writeFile(path.join(root, ".llmwiki", "config.json"),
    JSON.stringify({ version: 1, review: { hold: ["low-confidence"], lowConfidenceThreshold: 0.5 } }));
}

/** The live concept page for a slug. */
export function conceptPage(root: string, slug: string): string {
  return path.join(root, CONCEPTS_DIR, `${slug}.md`);
}

/** Approve through the real command; true when it was accepted. */
export async function approveVia(root: string, via: Via, id: string): Promise<boolean> {
  if (via === "batch") return (await approveBatch(root, id)).results[0]!.status === "approved";
  const cwd = process.cwd();
  process.chdir(root);
  try { await reviewApproveCommand(id); } finally { process.chdir(cwd); }
  const accepted = process.exitCode !== 1;
  process.exitCode = 0;
  return accepted;
}
