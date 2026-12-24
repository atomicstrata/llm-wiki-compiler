/**
 * One plain line telling a reviewer that a pending proposal's target page moved on.
 * It reuses the approval's own target check, read-only, so the line cannot disagree
 * with what approval will do. The two cases differ: a proposal that replaced one made
 * stale by an edit can still be approved, while a stale one is refused.
 */
import { targetUnchangedSincePropose } from "./target-precondition.js";
import type { ReviewCandidate } from "../utils/types.js";

const UNRESOLVED_EDIT_NOTICE = "The page was edited since an earlier proposal, so compare the two before approving.";
const STALE_NOTICE = "The page changed since this proposal was staged, or cannot be checked, so approval will refuse it and keep the page.";

/** The notice for a proposal, or null when its target is as it was staged and no edit is unresolved. */
export async function staleProposalNotice(root: string, candidate: ReviewCandidate): Promise<string | null> {
  if (!(await targetUnchangedSincePropose(root, candidate))) return STALE_NOTICE;
  return candidate.unresolvedEdit === true ? UNRESOLVED_EDIT_NOTICE : null;
}
