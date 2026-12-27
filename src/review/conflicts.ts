/**
 * Read-only collection of the cross-page conflicts a pending proposal DECLARES.
 *
 * A proposal declares conflicts in its `contradictedBy` frontmatter. Compile
 * extraction fills it from the model's `contradicted_by` (which names concepts);
 * lint, SDK and saved-answer proposals can carry it too. Nothing else shows a
 * reviewer WHICH live concept page is disputed or what either side cites. This
 * module resolves each named slug to a concept page through the hardened page
 * reader and binds the cited paragraphs of both sides to their exact source text,
 * reusing the candidate evidence reader.
 *
 * It makes no model call and writes nothing. It never says which claim is right:
 * it shows only declared conflicts, so an empty result means "none declared", not
 * "none exist". A live page's spans are never labelled verified, because the
 * project's source hash does not say what that page was generated from. A failure
 * to read evidence is carried on the result so the conflict is still shown.
 */
import path from "node:path";
import { listCandidates } from "../compiler/candidates.js";
import { isConnectorCandidate } from "../connectors/origin.js";
import { hardenedPageReads } from "./hardened-page-reads.js";
import { candidateAssessments, currentEvidenceReader } from "../eval/candidate-evidence.js";
import { isPageSlugComponent } from "../pages/read.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import { parseFrontmatter, parseProvenanceMetadata } from "../utils/markdown.js";
import { readStateClassified } from "../utils/state.js";
import type { CandidateAssessment, CandidateEvidence, CandidateReference } from "../eval/candidate-types.js";
import type { ContradictionRef, ReviewCandidate } from "../utils/types.js";

/** Cited paragraphs shown per side; the model does not say which one is disputed. */
const MAX_CLAIMS_PER_SIDE = 5;
/** Longest excerpt shown per cited span. */
export const MAX_EXCERPT_CHARACTERS = 1200;

export interface ConflictSpan {
  file: string;
  lineStart?: number;
  lineEnd?: number;
  /** Freshness against the compile-time hash, as the candidate evidence reader reports it. */
  status: CandidateEvidence["status"];
  /** Exact cited lines of the current source; absent when stale, missing, out of range or empty. */
  excerpt?: string;
  excerptTruncated?: boolean;
  /** Why there is no excerpt. */
  reason?: string;
}

export interface ConflictClaim { paragraph: number; text: string; textTruncated: boolean; spans: ConflictSpan[] }

/** Longest claim text shown per paragraph. */
export const MAX_CLAIM_CHARACTERS = 600;

export interface ConflictSide {
  /** The first cited paragraphs, in page order. */
  claims: ConflictClaim[];
  /** Cited paragraphs not shown. */
  omitted: number;
  /** Set when the evidence could not be read; the page is still reported. */
  evidenceError?: string;
  /** Set when compile-time hashes could not be loaded, so "unrecorded" is not the whole story. */
  hashesUnavailable?: string;
  /** A live page's side: its spans are never labelled verified against what the page was generated from. */
  live?: true;
}

/** How a named slug resolved. `replaces` is the live page this approval would overwrite. */
export type DisputedKind = "live" | "replaces" | "pending" | "missing" | "unreadable";

export interface DisputedPage {
  slug: string;
  kind: DisputedKind;
  /** The proposal's own words for the conflict, unverified. */
  reason?: string;
  pendingId?: string;
  /** The page is on disk but flagged `orphaned`, so it is not part of the current wiki. */
  orphaned?: boolean;
  side?: ConflictSide;
  /** Why a page that may exist could not be read; never reported as "missing". */
  unreadableReason?: string;
}

/**
 * `reported`: the proposal declares these conflicts. `external-body`: the
 * body came from a connector or an import, so its frontmatter is untrusted text and
 * only the bare fact that it names conflicts is reported.
 */
export type ReviewConflicts =
  | { kind: "reported"; proposal: ConflictSide; disputes: DisputedPage[] }
  | { kind: "external-body"; named: number };

/** A live page that approval left in place, or the reason that could not be established. */
export interface StillLive { slug: string; unreadableReason?: string; orphaned?: boolean }

/** The first `max` characters, cut on a character boundary so a surrogate pair is never split. */
export function truncateText(text: string, max: number): { text: string; truncated: boolean } {
  const characters = Array.from(text);
  return characters.length > max ? { text: characters.slice(0, max).join(""), truncated: true } : { text, truncated: false };
}

/** True when approving the proposal writes `wiki/concepts/<slug>.md`: the only kind of page a named slug can mean. */
function targetsConceptPage(candidate: ReviewCandidate): boolean {
  return candidate.targetDirectory !== "queries" && candidate.targetEntityType === undefined;
}

/** True when the body did not come from this project's own extraction. */
function hasExternalBody(candidate: ReviewCandidate): boolean {
  return isConnectorCandidate(candidate) || candidate.reviewMode === "imported";
}

/** Placeholder identity: the evidence reader needs one, this view has no report to bind it to. */
const VIEW_REFERENCE: CandidateReference = { id: "review-show", target: "", generatedAt: "", revision: "", contentHash: "" };

/** The conflicts a proposal body declares, deduplicated by slug. */
export function reportedContradictions(body: string): ContradictionRef[] {
  const refs = parseProvenanceMetadata(parseFrontmatter(body).meta).contradictedBy ?? [];
  return refs.filter((ref, index) => refs.findIndex(other => other.slug === ref.slug) === index);
}

/** A concept page lookup: found, absent, or present-but-unreadable (never conflated with absent). */
type LivePage = { state: "found"; content: string; orphaned: boolean } | { state: "absent" } | { state: "unreadable"; reason: string };

/** Why a read failed, without echoing a path. */
function failureReason(error: unknown): string {
  return error instanceof Error ? error.message : "read failed";
}

/**
 * A concept page by slug through the hardened page reader: found, absent (verified ENOENT),
 * or unreadable (a link, FIFO, directory, oversize file or fault, which may mean it exists).
 * A named slug means a concept (the extraction prompt names concepts), never a queries page.
 */
async function lookupLivePage(root: string, slug: string): Promise<LivePage> {
  if (!isPageSlugComponent(slug)) return { state: "unreadable", reason: "not a valid page name" };
  try {
    const content = await hardenedPageReads(root).readText(path.join(CONCEPTS_DIR, `${slug}.md`));
    return { state: "found", content, orphaned: parseFrontmatter(content).meta.orphaned === true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
    return { state: "unreadable", reason: `page exists but could not be read (${failureReason(error)})` };
  }
}

/** Compile-time source hashes for a page's sources, or why they could not be loaded. */
async function liveHashes(root: string, slug: string): Promise<{ hashes: Record<string, string>; unavailable?: string }> {
  const state = await readStateClassified(root).catch((error: unknown) => ({ status: "unreadable", reason: failureReason(error) }));
  if (state.status !== "ok" || !("state" in state)) return { hashes: {}, unavailable: `compile state is ${state.status}` };
  const entries = Object.entries(state.state.sources).filter(([, source]) => source.concepts.includes(slug));
  return { hashes: Object.fromEntries(entries.map(([file, source]) => [file, source.hash])) };
}

/** The proposal's own compile-time hashes. */
function proposalHashes(candidate: ReviewCandidate): Record<string, string> {
  return Object.fromEntries(Object.entries(candidate.sourceStates ?? {}).map(([file, source]) => [file, source.hash]));
}

/** One span of an assessment as a reviewer reads it. The evidence reader marks an empty excerpt unjudgeable. */
function spanOf(item: CandidateAssessment): ConflictSpan {
  const evidence = item.evidence!;
  const base = { file: evidence.file, lineStart: evidence.lineStart, lineEnd: evidence.lineEnd, status: evidence.status };
  const text = evidence.spanText;
  if (text === undefined || item.status === "unjudgeable") return { ...base, reason: item.reason };
  const cut = truncateText(text, MAX_EXCERPT_CHARACTERS);
  return { ...base, excerpt: cut.text, excerptTruncated: cut.truncated };
}

/** Claim text with whitespace collapsed and a bounded length. */
function claimText(raw: string): Pick<ConflictClaim, "text" | "textTruncated"> {
  const cut = truncateText(raw.replace(/\s+/g, " "), MAX_CLAIM_CHARACTERS);
  return { text: cut.text, textTruncated: cut.truncated };
}

/** Group span assessments by paragraph, in page order. */
function claimsOf(assessments: CandidateAssessment[]): ConflictClaim[] {
  const claims = new Map<number, ConflictClaim>();
  for (const item of assessments.filter(entry => entry.evidence)) {
    const claim = claims.get(item.paragraph) ?? { paragraph: item.paragraph, ...claimText(item.claimText), spans: [] };
    claim.spans.push(spanOf(item));
    claims.set(item.paragraph, claim);
  }
  return [...claims.values()];
}

/**
 * A live page's spans are never verified: the project's hash of a source says what the LAST
 * approval recorded, not what this page was generated from (approving one of several proposals
 * from a source advances it for all). A match is therefore shown as unverified; a mismatch still
 * says the source changed since the last compile, and its text stays withheld.
 */
function unverify(claims: ConflictClaim[]): void {
  for (const span of claims.flatMap(claim => claim.spans)) {
    if (span.status === "matches-generation") span.status = "unrecorded";
    if (span.status === "changed") span.reason = "The project state shows this source changed since the last compile.";
  }
}

/** The cited paragraphs of one page body bound to current source text; read errors are carried, not thrown. */
async function sideOf(root: string, body: string, hashes: Record<string, string>, live: { unavailable?: string } | null = null): Promise<ConflictSide> {
  try {
    const { assessments } = await candidateAssessments({ body, hashes }, VIEW_REFERENCE, currentEvidenceReader(root));
    const claims = claimsOf(assessments);
    if (live) unverify(claims);
    return { claims: claims.slice(0, MAX_CLAIMS_PER_SIDE), omitted: Math.max(0, claims.length - MAX_CLAIMS_PER_SIDE),
      hashesUnavailable: live?.unavailable, ...(live ? { live: true as const } : {}) };
  } catch (error) {
    return { claims: [], omitted: 0, evidenceError: error instanceof Error ? error.message : "evidence could not be read" };
  }
}

/** Resolve one named slug to a live concept page, a pending concept proposal, an unreadable page, or nothing. */
async function resolveDispute(root: string, candidate: ReviewCandidate, ref: ContradictionRef): Promise<DisputedPage> {
  const named = { slug: ref.slug, reason: ref.reason };
  const live = await lookupLivePage(root, ref.slug);
  if (live.state === "found") {
    const { hashes, unavailable } = await liveHashes(root, ref.slug);
    const kind = ref.slug === candidate.slug && targetsConceptPage(candidate) ? "replaces" : "live";
    return { ...named, kind, orphaned: live.orphaned || undefined, side: await sideOf(root, live.content, hashes, { unavailable }) };
  }
  if (live.state === "unreadable") return { ...named, kind: "unreadable", unreadableReason: live.reason };
  const pending = await listCandidates(root).then(list => ({ list }), (error: unknown) => ({ error: failureReason(error) }));
  if ("error" in pending) return { ...named, kind: "unreadable", unreadableReason: `pending proposals could not be read (${pending.error})` };
  const match = pending.list.find(item => item.slug === ref.slug && item.id !== candidate.id && targetsConceptPage(item));
  return match ? { ...named, kind: "pending", pendingId: match.id } : { ...named, kind: "missing" };
}

/**
 * The conflicts one pending proposal declares, or null when its body declares none.
 * Never throws for evidence problems and never writes.
 */
export async function collectReviewConflicts(root: string, candidate: ReviewCandidate): Promise<ReviewConflicts | null> {
  const refs = reportedContradictions(candidate.body);
  if (refs.length === 0) return null;
  if (hasExternalBody(candidate)) return { kind: "external-body", named: refs.length };
  const proposal = await sideOf(root, candidate.body, proposalHashes(candidate));
  const disputes = await Promise.all(refs.map(ref => resolveDispute(root, candidate, ref)));
  return { kind: "reported", proposal, disputes };
}

/**
 * Concept pages the proposal named that are still on disk (or could not be checked) now that it
 * is approved. Empty for an external body, whose naming is untrusted.
 */
export async function stillLiveDisputes(root: string, candidate: ReviewCandidate): Promise<StillLive[]> {
  if (hasExternalBody(candidate)) return [];
  const found: StillLive[] = [];
  for (const ref of reportedContradictions(candidate.body)) {
    if (ref.slug === candidate.slug && targetsConceptPage(candidate)) continue;
    const live = await lookupLivePage(root, ref.slug);
    if (live.state === "found") found.push({ slug: ref.slug, ...(live.orphaned ? { orphaned: true } : {}) });
    if (live.state === "unreadable") found.push({ slug: ref.slug, unreadableReason: live.reason });
  }
  return found;
}

/** Whether an external body declares conflicts; its frontmatter is untrusted, so only that fact is shown. */
export function namesExternalConflicts(candidate: ReviewCandidate): boolean {
  return hasExternalBody(candidate) && reportedContradictions(candidate.body).length > 0;
}
