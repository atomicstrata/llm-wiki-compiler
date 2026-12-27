/**
 * A source saved while the model is extracting it must be recompiled.
 *
 * The compile reads a source, calls the model, and builds the page from that
 * text. The recorded source hash has to describe the SAME text; a hash taken
 * from the file again afterwards would describe the edit, and the next compile
 * would skip the source as unchanged while the wiki holds the old text. The
 * edit is made inside the mocked model call, so there is no timing involved.
 */
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "bun:test";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates } from "../src/compiler/candidates.js";
import reviewApproveCommand from "../src/commands/review-approve.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { readState } from "../src/utils/state.js";
import { useReconciliationProject } from "./fixtures/reconciliation-project.js";

const ORIGINAL = "# Sample\n\nOriginal evidence about the topic.";
const EDITED = "# Sample\n\nEdited evidence about the topic, saved during extraction.";
const ctx = useReconciliationProject({ dirSuffix: "edit-during-extraction", sourceContent: ORIGINAL });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sourcePath = () => path.join(ctx.dir, "sources/sample.md");

/**
 * Extraction that changes the source once, as a person would mid-call: new text,
 * `null` to delete it, or `"unreadable"` to replace it with a directory.
 */
function mockExtractionEditing(during: string | null) {
  let edited = false;
  const toolCall = vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(async () => {
    if (!edited) {
      edited = true;
      if (during === null) rmSync(sourcePath());
      else if (during === "unreadable") { rmSync(sourcePath()); mkdirSync(sourcePath()); }
      else writeFileSync(sourcePath(), during);
    }
    return JSON.stringify({ concepts: [{ concept: "Topic", summary: "A topic.", is_new: true, confidence: 0.9 }] });
  });
  vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue("Topic body.\n");
  return toolCall;
}

/** The next compile must send the edited text to the model exactly once. */
async function expectEditRecompiled(toolCall: ReturnType<typeof mockExtractionEditing>): Promise<void> {
  toolCall.mockClear();
  await compileAndReport(ctx.dir);
  expect(toolCall).toHaveBeenCalledTimes(1);
  expect(toolCall.mock.calls[0][0]).toContain("saved during extraction");
}

describe("source edited during extraction", () => {
  it("records the hash of the extracted text and recompiles the edit", async () => {
    const toolCall = mockExtractionEditing(EDITED);
    expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
    expect((await readState(ctx.dir)).sources["sample.md"].hash).toBe(sha(ORIGINAL));
    await expectEditRecompiled(toolCall);
  });

  it("keeps the extracted-text hash in a review proposal and recompiles the edit after approval", async () => {
    const toolCall = mockExtractionEditing(EDITED);
    expect((await compileAndReport(ctx.dir, { review: true })).errors).toEqual([]);
    const [candidate] = await listCandidates(ctx.dir);
    expect(candidate.sourceStates?.["sample.md"].hash).toBe(sha(ORIGINAL));
    const cwd = process.cwd();
    process.chdir(ctx.dir);
    try { await reviewApproveCommand(candidate.id); } finally { process.chdir(cwd); }
    expect((await readState(ctx.dir)).sources["sample.md"].hash).toBe(sha(ORIGINAL));
    await expectEditRecompiled(toolCall);
  });

  it("compiles a source deleted during extraction and treats it as deleted on the next run", async () => {
    // Before the hash came from the extracted text, this compile threw ENOENT when it
    // hashed the missing file again; now it completes and the next run sees the deletion.
    const toolCall = mockExtractionEditing(null);
    expect((await compileAndReport(ctx.dir)).errors).toEqual([]);
    expect((await readState(ctx.dir)).sources["sample.md"].hash).toBe(sha(ORIGINAL));
    toolCall.mockClear();
    const next = await compileAndReport(ctx.dir);
    expect(next.errors).toEqual([]);
    expect(toolCall).not.toHaveBeenCalled();
    expect(JSON.stringify((await readState(ctx.dir)).sources["sample.md"] ?? null)).toBe("null");
  });

  describe("when proposals are staged, a source that cannot be read stops the run", () => {
    const HOLD = { version: 1, review: { hold: ["low-confidence"], lowConfidenceThreshold: 0.95 } };
    const modes: Array<[string, string | null, boolean]> = [
      ["deleted, compile --review", null, true],
      ["unreadable, compile --review", "unreadable", true],
      ["deleted, review policy hold", null, false],
      ["unreadable, review policy hold", "unreadable", false],
    ];
    it.each(modes)("%s: fails and stages no proposal", async (_name, during, review) => {
      if (!review) await writeFile(path.join(ctx.dir, ".llmwiki/config.json"), JSON.stringify(HOLD));
      mockExtractionEditing(during);
      await expect(compileAndReport(ctx.dir, { review })).rejects.toThrow();
      expect(await listCandidates(ctx.dir)).toEqual([]);
      expect(Object.keys((await readState(ctx.dir)).sources)).toEqual([]);
    });

    it("an edited source that still exists keeps working under review", async () => {
      mockExtractionEditing(EDITED);
      expect((await compileAndReport(ctx.dir, { review: true })).errors).toEqual([]);
      expect(await listCandidates(ctx.dir)).toHaveLength(1);
    });
  });
});
