/**
 * Commander action for `llmwiki review approve <id>`.
 *
 * Promotes a pending candidate into the live wiki: writes the page body to
 * wiki/concepts/<slug>.md, refreshes the index/MOC, updates embeddings, and
 * removes the candidate file. Approval never re-invokes the LLM — the body
 * stored in the candidate is written verbatim.
 *
 * All mutations are performed under `.llmwiki/lock` to prevent races with a
 * concurrent compile or sibling approve/reject. The candidate is re-read under
 * the lock (TOCTOU guard) — if it disappears between the fast-fail check and
 * lock acquisition (e.g. a concurrent reject ran first), the approval aborts
 * cleanly rather than writing a page from a stale in-memory snapshot.
 *
 * ATOMICITY (scope — do not over-promise). Only the PAGE BYTE-WRITE is journalled
 * and atomic (via the planner/executor batch). The post-write tail —
 * source-state persist, index/MOC/embeddings refresh, and candidate cleanup —
 * runs under the SAME lock but is NOT part of the journal batch: it is
 * best-effort and IDEMPOTENT / re-derivable. A crash anywhere in the tail leaves
 * the page written but the candidate possibly un-cleared; recovery is simply
 * re-running `approve` (idempotent) or a `refresh` (which re-derives the index,
 * MOC, embeddings, and source state). The whole operation is NOT a single atomic
 * transaction; only the page write is.
 *
 * ONE BODY, EXPLICIT COLLABORATORS. {@link approveUnderLockWith} is the body of
 * the under-lock approval. It is handed {@link ReviewApproveSteps}, each a whole
 * DOMAIN step of its own owner, none a storage port: the custody-aware candidate
 * re-read, the target precondition, the candidate-store access check, the
 * publication/answer check and the typed promotion are AUTHORITY collaborators
 * that stay root-bound; the planner, the executor, the review tail and the
 * candidate deletion are the write collaborators. The root
 * {@link reviewApproveCommand} path passes {@link localReviewApproveSteps}, which
 * bind cleanup to the reviewed file before publication. The body keeps every decision:
 * the order read → connector pin → target → store access → publication → typed
 * or default write → tail → delete, every refusal message and `process.exitCode`,
 * the default-page validation, the answer-plan check, and deletion ONLY after
 * the tail succeeded. The lock and its recovery gate stay with
 * `runReviewUnderLock`, outside this body.
 */

import path from "path";
import { validateWikiPage } from "../utils/markdown.js";
import { planPageMutation, type PagePlannedMutation, type PlanPageInput, type PlanResult } from "../trust/planner.js";
import { applyApprovedMutationsLocked } from "../trust/executor.js";
import {
  applyTypedCandidate,
  CandidateProfileError,
  CandidatePromotionBlockedError,
} from "../trust/promote.js";
import { EntityFieldContractError } from "../profile/field-contract.js";
import { LifecycleTransitionError } from "../profile/lifecycle.js";
import {
  RelationPreconditionUnmetError,
  RelationPreconditionUnverifiableError,
} from "../relations/enforce-precondition.js";
import {
  ArtifactPreconditionUnmetError,
  ArtifactPreconditionUnverifiableError,
} from "../artifacts/enforce-precondition.js";
import { prepareCandidateDeletion } from "../compiler/candidates.js";
import {
  assertCandidateMutationAccess,
  CandidateCustodyUnavailableError,
} from "../compiler/candidate-custody.js";
import { UnsafeCandidateDirError } from "../compiler/candidate-store-paths.js";
import { sha256Text } from "../connectors/hash.js";
import { isConnectorCandidate } from "../connectors/origin.js";
import { CONCEPTS_DIR, QUERIES_DIR } from "../utils/constants.js";
import * as output from "../utils/output.js";
import type { ReviewCandidate } from "../utils/types.js";
import { stillLiveDisputes } from "../review/conflicts.js";
import { safeText } from "../review/conflicts-format.js";
import { runReviewUnderLock, readCandidateUnderLock } from "./review-helpers.js";
import { checkCandidatePublication, checkAnswerPlan, isValidatedAnswer } from "./review-publication.js";
import { finalizeReviewApprovals } from "./review-finalize.js";
import { targetUnchangedSincePropose } from "../review/target-precondition.js";

/** CLI/API options accepted by `review approve`. */
export interface ReviewApproveOptions {
  /** Required for connector candidates: sha256 printed by `review show`. */
  draftContentHash?: string;
}

/** The collaborators one under-lock approval composes; none is storage. */
export interface ReviewApproveSteps {
  /** AUTHORITY. The custody-aware re-read; reports and returns null when gone. Local: `readCandidateUnderLock(root, id)`. */
  readCandidate(root: string, id: string): Promise<ReviewCandidate | null>;
  /** AUTHORITY. Local: `targetUnchangedSincePropose(root, candidate)`. */
  targetUnchanged(root: string, candidate: ReviewCandidate): Promise<boolean>;
  /** AUTHORITY. Throws when the candidate store is unavailable or ambiguous. Local: `assertCandidateMutationAccess(root, false)`. */
  assertMutationAccess(root: string): Promise<void>;
  /** AUTHORITY. Reports its own refusal. Local: `checkCandidatePublication(root, candidate)`. */
  checkPublication(root: string, candidate: ReviewCandidate): Promise<boolean>;
  /** AUTHORITY + write. Local: `applyTypedCandidate(root, candidate)`. */
  applyTyped(root: string, candidate: ReviewCandidate): Promise<string>;
  /** The planner. Local: `planPageMutation(input)`. */
  plan(input: PlanPageInput): Promise<PlanResult>;
  /** The held-lock executor. Local: `applyApprovedMutationsLocked(root, planned)`. */
  applyPlanned(root: string, planned: PagePlannedMutation[]): Promise<unknown>;
  /** The review tail. Local: `finalizeReviewApprovals(root, candidates)`. */
  finalize(root: string, candidates: ReviewCandidate[]): Promise<void>;
  /** Validate custody now and return cleanup for that exact record. */
  prepareDeletion(root: string, id: string, candidate: ReviewCandidate): Promise<() => Promise<unknown>>;
  /** Read-only report after approval; reports its own trouble and never throws or sets the exit code. Local: {@link reportStillDisputed}. */
  reportDisputes(root: string, candidate: ReviewCandidate): Promise<void>;
}

/** Local disk operations for single-candidate approval; not exported by a package index. */
const localReviewApproveSteps: ReviewApproveSteps = Object.freeze({
  readCandidate: (root: string, id: string) => readCandidateUnderLock(root, id),
  targetUnchanged: (root: string, candidate: ReviewCandidate) => targetUnchangedSincePropose(root, candidate),
  assertMutationAccess: (root: string) => assertCandidateMutationAccess(root, false),
  checkPublication: (root: string, candidate: ReviewCandidate) => checkCandidatePublication(root, candidate),
  applyTyped: (root: string, candidate: ReviewCandidate) => applyTypedCandidate(root, candidate),
  plan: (input: PlanPageInput) => planPageMutation(input),
  applyPlanned: (root: string, planned: PagePlannedMutation[]) => applyApprovedMutationsLocked(root, planned),
  finalize: (root: string, candidates: ReviewCandidate[]) => finalizeReviewApprovals(root, candidates),
  prepareDeletion: (root: string, id: string, candidate: ReviewCandidate) => prepareCandidateDeletion(root, id, candidate),
  reportDisputes: (root: string, candidate: ReviewCandidate) => reportStillDisputed(root, candidate),
});

/** Approve a pending candidate by promoting its body into wiki/concepts/. */
export default async function reviewApproveCommand(
  id: string,
  options: ReviewApproveOptions = {},
): Promise<void> {
  await runReviewUnderLock(id, (root, lockedId) => approveUnderLock(root, lockedId, options));
}

/**
 * Perform all wiki mutations for an approval while holding the lock.
 *
 * Re-reads the candidate under the lock so that a concurrent reject that ran
 * between the pre-lock fast-fail and lock acquisition is detected. Aborts with
 * exit code 1 if the candidate has disappeared. Page-body validation is routed
 * per target: DEFAULT candidates are gated by the title-requiring
 * {@link validateWikiPage} (in {@link routeDefaultPageWrite}); TYPED candidates
 * skip it and instead rely on {@link applyTypedCandidate}'s profile-aware
 * field-contract validation, since non-default entity types need not require a
 * `title`.
 */
async function approveUnderLock(
  root: string,
  id: string,
  options: ReviewApproveOptions,
): Promise<void> {
  return approveUnderLockWith(localReviewApproveSteps, root, id, options);
}

/** THE ONE BODY of the under-lock approval, over the collaborators it is handed. The caller holds the lock. */
export async function approveUnderLockWith(
  steps: ReviewApproveSteps,
  root: string,
  id: string,
  options: ReviewApproveOptions,
): Promise<void> {
  const candidate = await steps.readCandidate(root, id);
  if (!candidate) return;
  if (!connectorPinMatches(candidate, options.draftContentHash)) {
    output.status(
      "!",
      output.error(
        "Candidate not approved: re-review required; body changed since you inspected it " +
          "or --draft-content-hash is missing.",
      ),
    );
    process.exitCode = 1;
    return;
  }
  if (!(await steps.targetUnchanged(root, candidate))) {
    output.status("!", output.error(staleTargetRefusal(candidate)));
    process.exitCode = 1;
    return;
  }
  if (!(await candidateNamespacesPermitApproval(steps, root, id))) return;

  if (!await steps.checkPublication(root, candidate)) return;
  const clearCandidate = await steps.prepareDeletion(root, id, candidate);
  const pagePath = await routeApprovedPageWrite(steps, root, candidate, id);
  if (!pagePath) return;
  output.status("+", output.success(`Approved → ${output.source(pagePath)}`));

  await steps.finalize(root, [candidate]);
  await clearCandidate();
  output.status("✓", output.dim(`Candidate ${id} cleared.`));
  await steps.reportDisputes(root, candidate);
}

/**
 * Name each live page this proposal disputed that approval left in place, after the
 * approval is complete. It is advice only: approval neither changes nor demotes those
 * pages, and nothing here can fail an approval that succeeded or change its exit code.
 */
async function reportStillDisputed(root: string, candidate: ReviewCandidate): Promise<void> {
  try {
    for (const page of await stillLiveDisputes(root, candidate)) {
      const slug = safeText(page.slug);
      output.status("!", output.warn(page.unreadableReason
        ? `Could not check whether ${slug} is still live and disputed: ${safeText(page.unreadableReason)}`
        : page.orphaned ? `Still on disk but orphaned: ${slug}` : `Still live and disputed: ${slug}`));
    }
  } catch (error) {
    output.status("!", output.warn(`Could not check for still-disputed pages: ${safeText(error instanceof Error ? error.message : "unknown error")}`));
  }
}

/** Refuse an unavailable or ambiguous review store before the first live effect. */
async function candidateNamespacesPermitApproval(steps: ReviewApproveSteps, root: string, id: string): Promise<boolean> {
  try {
    await steps.assertMutationAccess(root);
    return true;
  } catch (error) {
    if (!(error instanceof CandidateCustodyUnavailableError) &&
        !(error instanceof UnsafeCandidateDirError)) throw error;
    output.status("!", output.error(`Candidate ${id} not approved: candidate store unavailable.`));
    process.exitCode = 1;
    return false;
  }
}

/** The recovery that fits each kind of proposal, in the order the kinds are recognized. */
const STALE_TARGET_RECOVERY: { applies(candidate: ReviewCandidate): boolean; text: string }[] = [
  { applies: isValidatedAnswer, text: "answer was staged. Regenerate and restage it with `query --save --review`, then reject this candidate." },
  { applies: (c) => c.connectorProvenance !== undefined, text: "page was fetched. Fetch it again against the current page, approve the new candidate, then reject this one." },
  { applies: (c) => c.reviewMode === "imported", text: "page was imported. Reject this candidate and merge the imported text into the current page by hand if you want it, or import the bundle again after removing the page." },
  { applies: (c) => c.sourceStates !== undefined, text: "proposal was staged. Run `llmwiki compile --review` to propose against the current page (the new proposal replaces this one), approve it, or reject this candidate. If the page already holds this proposal's text, reject it." },
];

/** True for every kind not listed above (SDK or typed staging, lint fixes, kinds not yet written): advice that holds for all of them. */
const GENERIC_STALE_RECOVERY = "proposal was staged. Propose it again against the current page (stage the page again, or re-run `lint --fix-propose` for a lint fix), approve the new candidate, then reject this one.";

/**
 * Explain a stale target precondition with the recovery that fits the candidate
 * kind, or the generic one that is true for any kind. The page and the candidate
 * are kept in every case.
 */
function staleTargetRefusal(candidate: ReviewCandidate): string {
  const recovery = STALE_TARGET_RECOVERY.find((kind) => kind.applies(candidate))?.text
    ?? GENERIC_STALE_RECOVERY;
  return `Candidate not approved: the target page changed since this ${recovery} The page and this candidate are kept.`;
}

/**
 * Connector candidates require an external operator pin.
 *
 * The comparison re-hashes the under-lock candidate body and deliberately ignores
 * any stored `connectorProvenance.draftContentHash`, which is self-attested data.
 */
export function connectorPinMatches(candidate: ReviewCandidate, supplied: string | undefined): boolean {
  if (!isConnectorCandidate(candidate)) return true;
  if (supplied === undefined) return false;
  return sha256Text(candidate.body) === supplied;
}

/**
 * Route the candidate's page write through the write planner/executor (CLP
 * Invariant 4) and return the ABSOLUTE page path it landed at, or `null` on a
 * refusal (exit code 1, candidate retained, nothing written).
 *
 * A candidate carrying `targetEntityType` (staged via the typed planner) routes
 * through {@link applyTypedCandidate} so it lands at `wiki/<entityType>/<slug>.md`
 * — NOT silently in concepts. A candidate without a typed target keeps the
 * EXISTING default concepts/queries path byte-for-byte. Both run under the
 * ALREADY-HELD review lock (no nested-lock deadlock).
 */
async function routeApprovedPageWrite(
  steps: ReviewApproveSteps,
  root: string,
  candidate: ReviewCandidate,
  id: string,
): Promise<string | null> {
  if (candidate.targetEntityType) {
    return routeTypedPageWrite(steps, root, candidate, id);
  }
  return routeDefaultPageWrite(steps, root, candidate, id);
}

/**
 * Route a TYPED candidate through the profile-validated typed planner. Refuses
 * (exit 1, candidate retained) when the project has no profile, the type is no
 * longer declared, the body violates the declared field contract, the body
 * performs an illegal lifecycle transition, a relation-count or artifact-existence
 * precondition for the entered gated state is unmet or unverifiable, or the re-plan
 * blocks — never a silent fall back to concepts. Returns the absolute
 * `wiki/<entityType>/<slug>.md` path on success.
 */
async function routeTypedPageWrite(
  steps: ReviewApproveSteps,
  root: string,
  candidate: ReviewCandidate,
  id: string,
): Promise<string | null> {
  try {
    const relPath = await steps.applyTyped(root, candidate);
    noteTypedReadIntegration(relPath);
    return path.join(root, relPath);
  } catch (err) {
    if (!isTypedPromotionRefusal(err)) throw err;
    output.status("!", output.error(`Candidate ${id} not approved: ${err.message}`));
    process.exitCode = 1;
    return null;
  }
}

/**
 * Whether `err` is a KNOWN typed-candidate promotion refusal surfaced by
 * {@link applyTypedCandidate} — a missing/undeclared profile
 * ({@link CandidateProfileError}), a blocked re-plan ({@link CandidatePromotionBlockedError}),
 * a field-contract violation ({@link EntityFieldContractError}), an illegal lifecycle
 * transition ({@link LifecycleTransitionError}), or a relation- / artifact-precondition
 * that is unmet or unverifiable. Any such error is reported as a clean "not approved"
 * (exit 1, candidate retained); ANY other error propagates. Returning `err is Error`
 * lets the caller read `err.message` after the guard. Centralized here so the routing
 * predicate reads flat rather than inflating {@link routeTypedPageWrite}.
 */
export function isTypedPromotionRefusal(err: unknown): err is Error {
  return (
    err instanceof CandidateProfileError ||
    err instanceof CandidatePromotionBlockedError ||
    err instanceof EntityFieldContractError ||
    err instanceof LifecycleTransitionError ||
    err instanceof RelationPreconditionUnmetError ||
    err instanceof RelationPreconditionUnverifiableError ||
    err instanceof ArtifactPreconditionUnmetError ||
    err instanceof ArtifactPreconditionUnverifiableError
  );
}

/**
 * Emit a one-line, non-error informational NOTE after a typed page is written,
 * summarising the current read-integration state: a typed entity page is now
 * surfaced in `status`, JSON export, the wiki index, the viewer graph, agent
 * context packs (lexical ranking + relation-edge expansion), and semantic search
 * (under its qualified EntityId, on the next compile). The note never touches
 * the exit code — a successful typed approval still exits 0.
 *
 * @param relPath - The project-relative `wiki/<entityType>/<slug>.md` path.
 */
function noteTypedReadIntegration(relPath: string): void {
  output.status(
    "i",
    output.info(
      `Typed page ${relPath} written. Visible in viewer graph, context packs ` +
        `(lexical + relation-edge), and semantic search (on next compile).`,
    ),
  );
}

/**
 * Route a DEFAULT candidate (no typed target) through the concepts/queries
 * planner exactly as before, preserving byte-for-byte parity. The
 * title-requiring {@link validateWikiPage} gate runs HERE — only for default
 * candidates — so a body that fails it is refused with the SAME message and exit
 * code 1 as before. `allowOverwrite` is true so re-approving upserts via
 * `update`. Returns the absolute `wiki/<dir>/<slug>.md` path on success, or
 * `null` on a failed validation / blocked plan.
 */
async function routeDefaultPageWrite(
  steps: ReviewApproveSteps,
  root: string,
  candidate: ReviewCandidate,
  id: string,
): Promise<string | null> {
  if (!validateWikiPage(candidate.body)) {
    output.status("!", output.error(`Candidate ${id} failed page validation; not approved.`));
    process.exitCode = 1;
    return null;
  }
  const { planned } = await steps.plan(defaultCandidatePlanInput(root, candidate));
  if (planned.length === 0) {
    output.status("!", output.error(`Candidate ${id} blocked by the write planner; not approved.`));
    process.exitCode = 1;
    return null;
  }
  if (!checkAnswerPlan(candidate, planned)) return null;
  await steps.applyPlanned(root, planned);
  const dir = candidate.targetDirectory === "queries" ? QUERIES_DIR : CONCEPTS_DIR;
  return path.join(root, dir, `${candidate.slug}.md`);
}

/** Plan a default candidate with the same overwrite and trust policy for both review commands. */
export async function planDefaultCandidateWrite(
  root: string,
  candidate: ReviewCandidate,
): Promise<PagePlannedMutation[]> {
  const { planned } = await planPageMutation(defaultCandidatePlanInput(root, candidate));
  return planned;
}

/** The planner input for a default candidate: one definition for both review commands. */
function defaultCandidatePlanInput(root: string, candidate: ReviewCandidate): PlanPageInput {
  const directory = candidate.targetDirectory === "queries" ? "queries" : "concepts";
  return {
    root,
    target: { kind: "raw", directory, slug: candidate.slug },
    body: candidate.body,
    origin: "review",
    reviewRouted: false,
    allowOverwrite: true,
  };
}
