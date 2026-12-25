/**
 * A live page's cited span is never labelled as verified against what the page was
 * generated from. The project's source hash is advanced by approving ONE of several
 * proposals made from a source, so it cannot vouch for the other pages built from it.
 */
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import reviewShowCommand from "../src/commands/review-show.js";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates, writeCandidate } from "../src/compiler/candidates.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { approveVia } from "./fixtures/review-target-approve.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";

const SOURCE = "# Sample\n\nOriginal text of the cited line.\nSecond line.\n";
const ctx = useCompileProject({ dirSuffix: "conflicts-unverified", sourceFile: "sample.md", sourceContent: SOURCE });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

/** One source yields Alpha and Beta; each page cites the same line. */
function stubTwoConcepts(): void {
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockResolvedValue(JSON.stringify({
    concepts: ["Alpha", "Beta"].map(concept => ({ concept, summary: `${concept} summary.`, is_new: true, confidence: 0.9 })) }));
  vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue("The cited line says something. ^[sample.md:3-3]");
}

/** Everything `review show` printed for `id`, from the project root. */
async function shown(id: string): Promise<string> {
  const log = vi.spyOn(console, "log");
  log.mockClear();
  const previous = process.cwd();
  process.chdir(ctx.dir);
  try { await reviewShowCommand(id); } finally { process.chdir(previous); }
  return log.mock.calls.flat().join("\n");
}

describe("a live page built from a source another approval advanced", () => {
  it("is not called unchanged or verified", async () => {
    stubTwoConcepts();
    await compileAndReport(ctx.dir, { review: true });
    for (const candidate of await listCandidates(ctx.dir)) await approveVia(ctx.dir, "single", candidate.id);
    await writeFile(path.join(ctx.dir, "sources/sample.md"), SOURCE.replace("Original text", "Edited text"));
    await compileAndReport(ctx.dir, { review: true });
    const ids = Object.fromEntries((await listCandidates(ctx.dir)).map(c => [c.slug, c.id]));
    expect(await approveVia(ctx.dir, "single", ids.alpha!)).toBe(true);
    const disputing = await writeCandidate(ctx.dir, { title: "Gamma", slug: "gamma", summary: "", sources: [],
      body: "---\ntitle: Gamma\ncontradictedBy:\n  - slug: beta\n---\n\nGamma claim.\n" });
    const out = await shown(disputing.id);
    expect(out).toContain("Live page beta is disputed");
    expect(out).not.toContain("source matches the hash recorded with this proposal");
    expect(out).toContain("NOT verified against what the page was generated from");
    await writeFile(path.join(ctx.dir, "sources/sample.md"), SOURCE.replace("Original text", "Text edited again"));
    const changed = await shown(disputing.id);
    expect(changed).toContain("no excerpt: The project state shows this source changed since the last compile.");
    expect(changed).not.toContain("Text edited again");
  });
});
