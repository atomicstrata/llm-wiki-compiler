/**
 * Shared under-lock destination checks for single and batch approval. A body
 * pin protects the candidate, not its live destination: proposed repairs must
 * also retain the target hash or absence they observed. Unverifiable targets
 * fail closed, including on retries after a successful page promotion.
 *
 * ONE BODY. {@link targetUnchangedSinceProposeFrom} decides over the one text
 * read it needs; {@link targetUnchangedSincePropose} keeps its signature and
 * reads through the hardened page reader (a link, FIFO or oversize page is never read). Only ENOENT proves absence.
 */
import path from "node:path";
import { hardenedPageReads } from "./hardened-page-reads.js";
import type { LegacyLocalReads } from "../storage/legacy-local-reads.js";
import { sha256Text } from "../connectors/hash.js";
import { CONCEPTS_DIR, QUERIES_DIR } from "../utils/constants.js";
import { assertCandidateSlug } from "../compiler/candidate-paths.js";
import type { ReviewCandidate } from "../utils/types.js";

/** Verify the destination still satisfies the proposal's exact preconditions. */
export async function targetUnchangedSincePropose(root: string, candidate: ReviewCandidate): Promise<boolean> {
  return targetUnchangedSinceProposeFrom(hardenedPageReads(root), candidate);
}

/** {@link targetUnchangedSincePropose} over the destination's text read: THE ONE BODY. Contradictory pins refuse before any read. */
export async function targetUnchangedSinceProposeFrom(reads: Pick<LegacyLocalReads, "readText">, candidate: ReviewCandidate): Promise<boolean> {
  if (candidate.expectTargetAbsent && candidate.expectedTargetHash !== undefined) return false;
  if (!candidate.expectTargetAbsent && candidate.expectedTargetHash === undefined) return true;
  try {
    const current = await reads.readText(candidateTargetRelPath(candidate));
    return targetTextSatisfiesProposal(candidate, current);
  } catch (error) {
    return candidate.expectTargetAbsent === true && (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * Whether the live page text still satisfies the proposal's pin. A page
 * byte-identical to the proposal's own text is what an interrupted approval wrote
 * before its finalize or cleanup failed; approving again rewrites those same bytes,
 * so no person's edit can be lost and the retry may complete. Shared with the
 * read-only review report so it agrees with approval.
 */
export function targetTextSatisfiesProposal(candidate: ReviewCandidate, current: string): boolean {
  const digest = sha256Text(current);
  if (typeof candidate.body === "string" && digest === sha256Text(candidate.body)) return true;
  return !candidate.expectTargetAbsent && digest === candidate.expectedTargetHash;
}

/**
 * Follow the same typed/default routing as the approval planner. The path is
 * project-relative; the storage binding joins the root back on.
 */
function candidateTargetRelPath(candidate: Pick<ReviewCandidate, "slug" | "targetEntityType" | "targetDirectory">): string {
  if (candidate.targetEntityType) {
    return path.join("wiki", candidate.targetEntityType, `${candidate.slug}.md`);
  }
  const directory = candidate.targetDirectory === "queries" ? QUERIES_DIR : CONCEPTS_DIR;
  return path.join(directory, `${candidate.slug}.md`);
}

/** The exact live page a proposal was staged against, or verified absence. */
export type TargetPrecondition = { expectedTargetHash: string } | { expectTargetAbsent: true };

/**
 * Stamp a draft staged WITHOUT a generation read (import, SDK, connectors) with the
 * page that exists at staging time: its exact text, or verified absence. Only ENOENT
 * proves absence. The slug and entity type are checked as single safe path components
 * before any path is built, and the page is read with the hardened reader (a link,
 * directory or FIFO cannot be recorded, so staging refuses instead of following or
 * hanging on it). The read and the later write are not one atomic step: an editor can
 * change the page between them, which approval's own check then catches.
 * A draft that already carries a pin keeps it.
 */
export async function withObservedTarget<D extends Pick<ReviewCandidate, "slug" | "targetEntityType" | "targetDirectory" | "expectedTargetHash" | "expectTargetAbsent">>(
  root: string,
  draft: D,
): Promise<D & Partial<TargetPrecondition>> {
  if (draft.expectedTargetHash !== undefined || draft.expectTargetAbsent) return draft;
  assertCandidateSlug(draft.slug);
  if (draft.targetEntityType !== undefined) assertCandidateSlug(draft.targetEntityType);
  try {
    const text = await hardenedPageReads(root).readText(candidateTargetRelPath(draft));
    return { ...draft, expectedTargetHash: sha256Text(text) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { ...draft, expectTargetAbsent: true as const };
  }
}
