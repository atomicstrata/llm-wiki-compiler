/**
 * @file test/review-conflicts.test.ts
 * @description `review show` surfaces a disagreement a proposal
 * declares, in both ingest orders, with the exact cited text of both sides and
 * honest evidence status, without changing any page.
 */
import { describe, expect, it } from "bun:test";
import { NOTEBOOK_SLUG, NOTEBOOK_TITLE, REVIEW_SLUG, REVIEW_TITLE, RIGHT_CLAIM, WRONG_CLAIM, useConflictProject } from "./fixtures/conflict-review.js";

const project = useConflictProject();
const wrong = { concept: REVIEW_TITLE, claimText: WRONG_CLAIM };
const right = { concept: NOTEBOOK_TITLE, claimText: RIGHT_CLAIM };

/** Publish `first`, then compile `second` for review and return its pending id. */
async function stage(first: "review" | "notebook", second: "review" | "notebook") {
  await project.ingest(first);
  await project.compile();
  await project.approveAll();
  await project.ingest(second);
  await project.compile();
  return project.pendingId(second === "review" ? REVIEW_SLUG : NOTEBOOK_SLUG);
}

describe("review show: conflicts a proposal declares", () => {
  it.each([
    ["review first, notebook second", "review", "notebook", REVIEW_SLUG, NOTEBOOK_SLUG, RIGHT_CLAIM, WRONG_CLAIM],
    ["notebook first, review second", "notebook", "review", NOTEBOOK_SLUG, REVIEW_SLUG, WRONG_CLAIM, RIGHT_CLAIM],
  ] as const)("%s", async (_name, first, second, liveSlug, pendingSlug, proposed, live) => {
    project.scripts = { [first]: first === "review" ? wrong : right, [second]: { ...(second === "review" ? wrong : right), contradictedBy: [liveSlug] } };
    const id = await stage(first, second);
    const livePage = await project.page(liveSlug);
    const out = await project.show(id);
    expect(out).toContain("Conflicts with other knowledge");
    expect(out).toContain(`Live page ${liveSlug} is disputed by this proposal`);
    expect(out).toContain(proposed);
    expect(out).toContain(live);
    expect(out).toContain("llmwiki has not checked which claim is correct");
    expect(await project.page(liveSlug)).toBe(livePage);
    expect(await project.pendingId(pendingSlug)).toBe(id);
  });
});
