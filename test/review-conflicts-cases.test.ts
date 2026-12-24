/**
 * @file test/review-conflicts-cases.test.ts
 * @description Edge cases of the declared-conflict view: same-slug replacement, a
 * compatible pair, a named page that does not exist, sources edited or removed
 * after compile, hostile model text, and what approval and `review list` say.
 */
import { describe, expect, it, vi } from "bun:test";
import { rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { writeCandidate } from "../src/compiler/candidates.js";
import { safeText } from "../src/review/conflicts-format.js";
import { truncateText } from "../src/review/conflicts.js";
import reviewListCommand from "../src/commands/review-list.js";
import { NOTEBOOK_SLUG, NOTEBOOK_TITLE, REVIEW_SLUG, REVIEW_TITLE, RIGHT_CLAIM, WRONG_CLAIM, editSource, useConflictProject } from "./fixtures/conflict-review.js";

const project = useConflictProject();
const wrong = { concept: REVIEW_TITLE, claimText: WRONG_CLAIM };
const right = { concept: NOTEBOOK_TITLE, claimText: RIGHT_CLAIM };

/** Publish the review write-up, then compile the notebook as a pending proposal with `extra` applied. */
async function stageNotebookAgainstLiveReview(extra: Record<string, unknown> = {}) {
  project.scripts = { review: wrong, notebook: { ...right, contradictedBy: [REVIEW_SLUG], ...extra } };
  await project.ingest("review");
  await project.compile();
  await project.approveAll();
  await project.ingest("notebook");
  await project.compile();
  return project.pendingId(NOTEBOOK_SLUG);
}

/** As above, then make the live page unreadable: a link that escapes its page directory exists but is refused. */
async function stageWithUnreadableLivePage(): Promise<string> {
  const id = await stageNotebookAgainstLiveReview();
  const livePath = path.join(project.ctx.dir, "wiki/concepts", `${REVIEW_SLUG}.md`);
  await rm(livePath);
  await symlink(path.join(project.ctx.dir, "sources", project.files.review), livePath);
  return id;
}

/** Approve every pending proposal and return what it printed. */
async function approveAndCapture(): Promise<string> {
  const log = vi.spyOn(console, "log");
  log.mockClear();
  await project.approveAll();
  return log.mock.calls.flat().join("\n");
}

describe("review show: conflict cases", () => {
  it("shows no section when the sources are compatible", async () => {
    project.scripts = { review: wrong, notebook: right };
    await project.ingest("review");
    await project.compile();
    await project.approveAll();
    await project.ingest("notebook");
    await project.compile();
    const out = await project.show(await project.pendingId(NOTEBOOK_SLUG));
    expect(out).not.toContain("Conflicts with other knowledge");
  });

  it("names a live page the proposal would replace as that, not as a separate page", async () => {
    project.scripts = { review: wrong, notebook: { ...right, concept: REVIEW_TITLE } };
    await project.ingest("review");
    await project.compile();
    await project.approveAll();
    project.scripts.notebook!.contradictedBy = [REVIEW_SLUG];
    await project.ingest("notebook");
    await project.compile();
    const out = await project.show(await project.pendingId(REVIEW_SLUG));
    expect(out).toContain(`Live page ${REVIEW_SLUG} is the page this approval would replace`);
    expect(out).toContain(WRONG_CLAIM);
  });

  it("says a named page that does not exist is not a live page", async () => {
    project.scripts = { review: { ...wrong, contradictedBy: ["no-such-page"] }, notebook: right };
    await project.ingest("review");
    await project.compile();
    const out = await project.show(await project.pendingId(REVIEW_SLUG));
    expect(out).toContain("Named page no-such-page: no live page or pending proposal has this slug.");
  });

  it("says a live page's source changed after compile and withholds its excerpt", async () => {
    const id = await stageNotebookAgainstLiveReview();
    await editSource(project, "review", "# Review\n\nThe trial ran for six weeks after all.\n");
    const out = await project.show(id);
    expect(out).toContain(`Live page ${REVIEW_SLUG} is disputed`);
    expect(out).toContain("project state shows this source changed since the last compile");
    expect(out).toContain("no excerpt: The project state shows this source changed since the last compile.");
    expect(out).not.toContain("six weeks after all");
  });

  it("says a removed source is unavailable and still shows the conflict", async () => {
    const id = await stageNotebookAgainstLiveReview();
    await rm(path.join(project.ctx.dir, "sources", project.files.review));
    await rm(path.join(project.ctx.dir, "sources", project.files.notebook));
    const out = await project.show(id);
    expect(out).toContain(`Live page ${REVIEW_SLUG} is disputed`);
    expect(out).toContain("source missing or unreadable");
    expect(out).toContain("no excerpt: Source is missing, unreadable, or outside sources/.");
  });

  it("escapes terminal control characters in model-supplied reasons", async () => {
    const id = await stageNotebookAgainstLiveReview({ reason: "bad\u001b[31m red \u202e text" });
    const out = await project.show(id);
    expect(out).toContain("Declared reason (unverified): bad\\u001b[31m red \\u202e text");
    expect(out).not.toContain("bad\u001b[31m");
  });
});

describe("review list and approve", () => {
  it("marks a declared conflict in the list", async () => {
    await stageNotebookAgainstLiveReview();
    const log = vi.spyOn(console, "log");
    log.mockClear();
    await reviewListCommandIn(project.ctx.dir);
    expect(log.mock.calls.flat().join("\n")).toContain(`declares a conflict with: ${REVIEW_SLUG}`);
  });

  it("says which disputed pages stay live after approval, and leaves them unchanged", async () => {
    await stageNotebookAgainstLiveReview();
    const before = await project.page(REVIEW_SLUG);
    const output = await approveAndCapture();
    expect(output).toContain(`Still live and disputed: ${REVIEW_SLUG}`);
    expect(await project.page(REVIEW_SLUG)).toBe(before);
    expect(process.exitCode ?? 0).toBe(0);
  });
});

/** Run `review list` from the project root, as the CLI would. */
async function reviewListCommandIn(root: string): Promise<void> {
  const previous = process.cwd();
  process.chdir(root);
  try { await reviewListCommand(); } finally { process.chdir(previous); }
}

describe("review show: untrusted and unreadable inputs", () => {
  it("reports a live page it cannot read as unreadable, never as missing", async () => {
    const id = await stageWithUnreadableLivePage();
    const out = await project.show(id);
    expect(out).toContain(`Named page ${REVIEW_SLUG} could not be checked`);
    expect(out).toContain("It may exist.");
    expect(out).not.toContain("no live page or pending proposal has this slug");
  });

  it("says approval could not check a page instead of hiding it, and still succeeds", async () => {
    await stageWithUnreadableLivePage();
    const output = await approveAndCapture();
    expect(output).toContain(`Could not check whether ${REVIEW_SLUG} is still live and disputed`);
    expect(process.exitCode ?? 0).toBe(0);
    expect(await project.page(NOTEBOOK_SLUG)).toContain(RIGHT_CLAIM);
  });

  it("says compile state could not be read rather than implying nothing was recorded", async () => {
    const id = await stageNotebookAgainstLiveReview();
    await writeFile(path.join(project.ctx.dir, ".llmwiki/state.json"), "not json");
    const out = await project.show(id);
    expect(out).toContain("compile-time hashes unavailable (compile state is corrupt)");
  });

  it.each(["connector", "imported"] as const)("does not present a %s body's naming as a finding", async mode => {
    const candidate = await writeCandidate(project.ctx.dir, { title: "Ext", slug: "ext", summary: "", sources: [], reviewMode: mode,
      body: `---\ntitle: Ext\ncontradictedBy:\n  - slug: ${REVIEW_SLUG}\n    reason: FORGED-FINDING\n---\n\nClaim. ^[x.md:1-1]\n` });
    const out = await project.show(candidate.id);
    expect(out).toContain("came from external content and names 1 conflicting page(s)");
    expect(out).not.toContain("Declared reason");
    expect(out.split("Conflicts with other knowledge")[1]).not.toContain("FORGED-FINDING");
  });
});

describe("review show: empty cited text", () => {
  it("says an empty cited line has no excerpt instead of showing a blank one", async () => {
    await writeFile(path.join(project.ctx.dir, "sources/blank.md"), "a\n\nb\n");
    const candidate = await writeCandidate(project.ctx.dir, { title: "T", slug: "t", summary: "", sources: ["blank.md"],
      body: "---\ntitle: T\ncontradictedBy:\n  - slug: nope\n---\n\nClaim. ^[blank.md:2-2]\n" });
    expect(await project.show(candidate.id)).toContain("no excerpt: Cited excerpt is empty.");
  });
});

describe("safeText and truncateText", () => {
  it("escapes a format character outside the basic plane as one whole escape", () => {
    expect(safeText("a\u{e0001}b")).toBe("a\\u{e0001}b");
  });

  it("keeps joiners in emoji and in Arabic and Indic text readable, escaping bidi controls", () => {
    const family = "👨\u200d👩\u200d👧";
    expect(safeText(`${family} می\u200cخواهم क्\u200dष \u202e`)).toBe(`${family} می\u200cخواهم क्\u200dष \\u202e`);
  });

  it("cuts on a character boundary so a surrogate pair is never split", () => {
    expect(truncateText("ab😀cd", 3)).toEqual({ text: "ab😀", truncated: true });
    expect(truncateText("ab", 3)).toEqual({ text: "ab", truncated: false });
  });
});
