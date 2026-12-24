/**
 * Which page a named slug means, what is read to show it, and how it is labelled:
 * concepts only, never a queries page; a pipe or an orphaned page is not shown as an
 * ordinary live page. Real ingest, compile and approval.
 */
import { describe, expect, it } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { writeCandidate } from "../src/compiler/candidates.js";
import { stillLiveDisputes } from "../src/review/conflicts.js";
import { makeNonRegularLeaf } from "./fixtures/fifo.js";
import { NOTEBOOK_SLUG, NOTEBOOK_TITLE, REVIEW_SLUG, REVIEW_TITLE, RIGHT_CLAIM, WRONG_CLAIM, useConflictProject } from "./fixtures/conflict-review.js";

const project = useConflictProject();
const wrong = { concept: REVIEW_TITLE, claimText: WRONG_CLAIM };
const right = { concept: NOTEBOOK_TITLE, claimText: RIGHT_CLAIM };
const NAMES_X = "---\ntitle: T\ncontradictedBy:\n  - slug: x\n---\n\nClaim.\n";

/** Publish the review write-up, then stage the notebook proposal naming it. */
async function stageNotebookNamingLiveReview(): Promise<string> {
  project.scripts = { review: wrong, notebook: { ...right, contradictedBy: [REVIEW_SLUG] } };
  await project.ingest("review");
  await project.compile();
  await project.approveAll();
  await project.ingest("notebook");
  await project.compile();
  return project.pendingId(NOTEBOOK_SLUG);
}

describe("a named slug means a concept page", () => {
  it("does not resolve a queries page of that name", async () => {
    await mkdir(path.join(project.ctx.dir, "wiki/queries"), { recursive: true });
    await writeFile(path.join(project.ctx.dir, "wiki/queries/x.md"), "---\ntitle: X\n---\nA saved answer.\n");
    const proposal = await writeCandidate(project.ctx.dir, { title: "T", slug: "t", summary: "", sources: [], body: NAMES_X });
    const out = await project.show(proposal.id);
    expect(out).toContain("Named page x: no live page or pending proposal has this slug.");
    expect(out).not.toContain("Live page x");
  });

  it("does not call a queries proposal of that name the page an approval would replace", async () => {
    await writeFile(path.join(project.ctx.dir, "wiki/concepts/x.md"), "---\ntitle: X\n---\nThe concept page.\n");
    const proposal = await writeCandidate(project.ctx.dir, { title: "X", slug: "x", summary: "", sources: [], targetDirectory: "queries", body: NAMES_X });
    const out = await project.show(proposal.id);
    expect(out).toContain("Live page x is disputed by this proposal");
    expect(out).not.toContain("would replace");
    expect((await stillLiveDisputes(project.ctx.dir, proposal)).map(page => page.slug)).toEqual(["x"]);
  });
});

describe("what the view reads and how it labels it", () => {
  it("does not hang on a cited source that is a pipe, and says it is unavailable", async () => {
    const id = await stageNotebookNamingLiveReview();
    const cited = path.join(project.ctx.dir, "sources", project.files.review);
    await rm(cited);
    await makeNonRegularLeaf(cited);
    const out = await project.show(id);
    expect(out).toContain("source missing or unreadable");
  });

  it("labels an orphaned page as on disk but orphaned, before and after approval", async () => {
    const id = await stageNotebookNamingLiveReview();
    const page = path.join(project.ctx.dir, "wiki/concepts", `${REVIEW_SLUG}.md`);
    await writeFile(page, "---\ntitle: Trial 7 Review\norphaned: true\n---\nOld text.\n");
    expect(await project.show(id)).toContain(`Page ${REVIEW_SLUG} is on disk but orphaned`);
    const candidate = (await (await import("../src/compiler/candidates.js")).listCandidates(project.ctx.dir)).find(c => c.id === id)!;
    expect(await stillLiveDisputes(project.ctx.dir, candidate)).toEqual([{ slug: REVIEW_SLUG, orphaned: true }]);
  });
});
