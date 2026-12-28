/**
 * Core type definitions for the llmwiki knowledge compiler.
 * All shared interfaces live here to keep the module boundary clean.
 */

import type { OnCompileProgress } from "./compile-progress.js";
import type { LeftOutOfPrompt } from "./prompt-limit.js";
import type { PageKind } from "../schema/types.js";
import type { HeldReason, PolicyHeldReasonCode, ReviewMode } from "../review/policy.js";
import type { EntityId } from "../profile/types.js";
import type { ConnectorProvenance } from "../connectors/types.js";
import type { TrustDecision } from "../trust/decision.js";
import type { PageId } from "./page-id.js";
import type { SelectedPageRef } from "../search/retrieval.js";
import type { AnswerCitationReport } from "../citations/answer-types.js";
import type { AnswerCitationManifest, ValidatedAnswerKind } from "../citations/answer-manifest.js";
import type { BatchCompileSummaryV1 } from "../compiler/batch/contracts.js";

/**
 * Lifecycle state of a concept or page's provenance.
 * - `extracted`: drawn directly from a source document.
 * - `merged`: synthesised from multiple sources during compilation.
 * - `inferred`: produced by the model from context, not directly cited.
 * - `ambiguous`: sources disagree or evidence is conflicting.
 * - `imported`: brought in from an external OKF bundle (durable origin marker
 *   that survives review approval; never produced by local compilation).
 */
export type ProvenanceState =
  | "extracted"
  | "merged"
  | "inferred"
  | "ambiguous"
  | "imported";

/**
 * Reference to another concept that contradicts the current one.
 * The slug points to the contradicting wiki page.
 */
export interface ContradictionRef {
  slug: string;
  reason?: string;
}

/**
 * Provenance metadata shared between extraction-time concept records and
 * page-frontmatter records. Both surfaces carry the same three optional
 * fields — confidence, lifecycle state, and contradictions — so a single
 * shared shape keeps the two ends of the pipeline from drifting apart as
 * new fields are added.
 *
 * Extended by {@link ExtractedConcept} and {@link WikiFrontmatter} via
 * `interface … extends ProvenanceMetadata`, so the JSON shapes
 * serialised on disk and over the LLM tool boundary stay byte-identical
 * to the previous flat layout (TypeScript erases the indirection at
 * compile time).
 *
 * `inferredParagraphs` used to live here too but was an unreliable
 * extraction-time guess about the future page body. It is now derived
 * from the rendered body at lint time (see
 * `checkInferredWithoutCitations`) — body is the single source of
 * truth, no metadata field involved.
 */
export interface ProvenanceMetadata {
  /** Numeric confidence in 0..1 — overall confidence in the content. */
  confidence?: number;
  /** Lifecycle state describing how the content was produced. */
  provenanceState?: ProvenanceState;
  /** Slugs of other concepts/pages whose evidence contradicts this one. */
  contradictedBy?: ContradictionRef[];
  /**
   * The prompt modifiers active when the page was generated, as `key=value`
   * pairs sorted by key. Absent when none were selected, and absent on pages
   * compiled before this was stamped. Distinguishes two pages carrying the same
   * `promptVersion`, which names the prompt implementation and not the run.
   */
  promptModifiers?: string[];
}

/** A single concept extracted from a source by the LLM. */
export interface ExtractedConcept extends ProvenanceMetadata {
  concept: string;
  summary: string;
  is_new: boolean;
  tags?: string[];
  /** The parts of the source that named this concept, when it was read in sections; absent when it was read whole. */
  spans?: TextSpan[];
}

/** A part of a text, as offsets into the string: `start` is in it, `end` is not. */
export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * A caller's attestation that one AUTHORED page was written from one exact
 * version of this source. It records what the caller declared, not what a model
 * extracted and not a certification: the compiler only checks that the named
 * page and source had these hashes when the attestation was registered.
 */
export interface SourceAttestation {
  /** SHA-256 of the authored page file at registration. */
  pageHash: string;
  /** SHA-256 of this source file at registration. */
  sourceHash: string;
  /** ISO timestamp of the registration. */
  attestedAt: string;
  /** Optional caller-supplied label for who or what made the attestation. */
  attestedBy?: string;
}

/** Per-source entry in .llmwiki/state.json. */
export interface SourceState {
  hash: string;
  concepts: string[];
  compiledAt: string;
  /** Optional committed extraction metadata; malformed or older entries are cache misses. */
  extraction?: { fingerprint: string; sourceHash: string; concepts: ExtractedConcept[] };
  /**
   * v2 typed-ownership mirror of {@link concepts}: each bare concept slug
   * minted into a branded `concepts/<slug>` {@link EntityId}. Kept ALONGSIDE
   * the v1 `concepts` list (never replacing it) so a v2 state stays losslessly
   * downgradeable. Present only after migration to `version: 2`.
   */
  entities?: EntityId[];
  /**
   * Caller-attested dependencies of AUTHORED pages on this source, keyed by page
   * slug. Deliberately separate from {@link concepts}: `concepts` also drives
   * compile regeneration, orphan pruning and `rm`, none of which may rewrite or
   * delete a page the compiler did not generate. Each attestation carries its own
   * source hash, so {@link hash} and model ownership are unaffected.
   */
  authored?: Record<string, SourceAttestation>;
}

/** Root shape of .llmwiki/state.json. */
export interface WikiState {
  version: 1 | 2;
  indexHash: string;
  sources: Record<string, SourceState>;
  /** Concept slugs frozen across batches to preserve content from deleted sources. */
  frozenSlugs?: string[];
  /**
   * v2 typed-ownership mirror of {@link frozenSlugs}: each frozen concept slug
   * minted into a branded `concepts/<slug>` {@link EntityId}. Kept ALONGSIDE
   * the v1 `frozenSlugs` list (never replacing it). Present only after
   * migration to `version: 2`.
   */
  frozenEntities?: EntityId[];
  /**
   * Digest of the user-selected prompt modifiers the last compile ran under —
   * see `promptModifiersDigest` in compiler/prompt-modifiers.ts. `""` records
   * "none selected", and an ABSENT field reads the same way — see
   * `promptModifiersChanged` for why absence is not its own third state.
   */
  promptModifiers?: string;
}

/** Change detection result for a single source file. */
export interface SourceChange {
  file: string;
  status: "new" | "changed" | "unchanged" | "deleted";
  /** Contribution retirement caused by selection policy, not a file unlink. */
  reason?: "deselected";
}

/** Wiki page frontmatter parsed from YAML. */
export interface WikiFrontmatter extends ProvenanceMetadata {
  title: string;
  sources: string[];
  summary: string;
  orphaned?: boolean;
  tags?: string[];
  aliases?: string[];
  createdAt: string;
  updatedAt: string;
  /**
   * Optional typed page kind. Defaults to "concept" when absent so existing
   * pages compiled before the schema layer existed continue to work.
   * Uses the canonical PageKind union from the schema layer — import is
   * type-only so it is erased at compile time and creates no runtime cycle.
   */
  kind?: PageKind;
}

/** Summary entry used in index.md generation. */
export interface PageSummary {
  title: string;
  slug: string;
  summary: string;
}

/** Structured result returned by the compile pipeline. */
export interface CompileResult {
  /** The sources this run set out to compile, also those that failed: see `errors`. */
  compiled: number;
  skipped: number;
  deleted: number;
  concepts: string[];
  pages: string[];
  errors: string[];
  /** Candidate IDs created by --review or policy-held compile outputs. */
  candidates?: string[];
  /** Structured review split for candidates created by the compile run. */
  review?: {
    held: ReviewedCandidateRef[];
    forced: ReviewedCandidateRef[];
  };
  /**
   * `"batch"` only on a batch compile of a project whose segmented compile
   * state is the authority; absent otherwise. Such a result keeps `concepts`
   * and `pages` EMPTY, `errors` holds at most one bounded summary line, and
   * `compiled`, `skipped` and `deleted` are counts. Its authoritative facts
   * are in {@link CompileResult.batch}; the per-source and per-page facts are
   * paged with `compile --report <runId>` / `compileReport(runId)`.
   */
  mode?: "batch";
  /** The batch run (id, phase, every counter; failures in `counts.failed` and `counts.pageErrors`), present exactly when `mode` is `"batch"`. */
  batch?: BatchCompileSummaryV1;
  /** What was left out of which model request to stay within `maxPromptBytes`; present exactly when that option was set. */
  leftOut?: LeftOutOfPrompt[];
}

/** Candidate reference returned in CompileResult.review. */
export interface ReviewedCandidateRef {
  id: string;
  slug: string;
  reasons: PolicyHeldReasonCode[];
}

/** Optional behaviour controls for the compile pipeline. */
export interface CompileOptions {
  /** Remove the requested 3–8 concepts per source; allow source-supported empty results. */
  noPagesLimit?: boolean;
  /**
   * Write generated pages as candidates under .llmwiki/candidates/ instead
   * of mutating wiki/. Reviewers approve/reject via `llmwiki review`.
   */
  review?: boolean;
  /**
   * Narrows a compile run to a subset of detected source changes. Applied to the
   * FULL change set from `detectChanges` (new | changed | deleted) immediately
   * after detection and BEFORE affected-source expansion. A change is processed
   * only if the predicate returns true; the deleted entries it keeps still go
   * through deletion/orphan bookkeeping. Omitted ⇒ all detected changes are
   * processed (normal compile). Used by `refresh --stale` to scope a run.
   */
  changeFilter?: (change: SourceChange) => boolean;
  /**
   * Skip schema seed-page generation (but still run index/MOC/link/embedding
   * finalization). Used by `refresh --stale` so a stale-repair run does not
   * write seed pages unrelated to the repair.
   */
  skipSeedPages?: boolean;
  /**
   * Maximum concurrent LLM calls during compile (extraction + page generation).
   * Set by the `--concurrency` flag; overrides LLMWIKI_COMPILE_CONCURRENCY and
   * the built-in default. Out-of-range values are clamped with a warning.
   */
  concurrency?: number;
  /**
   * Extra instructions appended to the built-in compile prompts, for a host
   * that needs deployment-specific editorial or publication guidance without
   * forking the prompts.
   *
   * ADDITIVE: it never replaces a built-in instruction, and it is placed before
   * the source material so the full instruction block still precedes the
   * content it describes. Blank or whitespace-only is the same as omitting it,
   * and omitting it leaves the prompt byte-identical.
   *
   * ADVISORY, not enforceable. It makes a model more likely to follow a rule; it
   * cannot make it obey one, and nothing verifies that it did. Anything that
   * must hold belongs in a lint rule or a trust gate.
   *
   * A prompt modifier: changing it invalidates pages compiled under the previous
   * policy, and its digest is recorded per page. See compiler/prompt-modifiers.ts.
   */
  systemPolicy?: string;
  /**
   * Refresh semantic embeddings after compilation. Defaults to true.
   * Set to false for a lexical-only build with no embedding-provider calls or
   * pending-embedding retries.
   */
  embeddings?: boolean;
  /**
   * Explicit per-source concept budget, an integer from 1 to 20 (CLI:
   * `compile --max-concepts <n>`). The extraction prompt and the tool schema's
   * `maxItems` state it, and an extraction answer over it fails before page
   * generation instead of being trimmed. Retained and new concepts count
   * together. Omitted ⇒ the default request and no change to any prompt.
   * Changing or clearing it recompiles the pages it shaped.
   */
  maxConceptsPerSource?: number;
  /**
   * Explicitly rebuild these sources (source-relative ids) even when their
   * bytes are unchanged: each is extracted again, never from a committed
   * extraction snapshot, and its shared-owner closure follows. Other detected
   * changes are processed as usual. Normalized, and each refused unless it is
   * a selected Markdown source and a confined regular file, before any effect
   * (see compiler/rebuild-sources.ts). Omitted ⇒ an ordinary compile.
   */
  rebuildSources?: readonly string[];
  /**
   * The time this compile records in pages, the index, its state and its
   * embeddings, instead of the current time, as `Date.toISOString()` writes it.
   */
  compiledAt?: string;
  /**
   * The most one model request of this compile may hold, in UTF-8 bytes: the
   * system text, the messages and the tool as JSON. Context is left out first
   * and source text last; the result's `leftOut` lists it. A source whose own
   * request cannot fit refuses the compile. Omitted ⇒ no such limit. Setting or
   * changing it recompiles nothing by itself.
   */
  maxPromptBytes?: number;
  /**
   * Read a source longer than this many UTF-8 bytes in sections of at most that
   * size, one request each, instead of whole. Omitted ⇒ every source is read
   * whole. Setting or changing it recompiles nothing by itself.
   */
  sectionBytes?: number;
  /** Told how far the run has got (see utils/compile-progress.ts). A segmented batch compile reports nothing. */
  onProgress?: OnCompileProgress;
}

/**
 * A pending wiki page change awaiting human review. Persisted as JSON under
 * .llmwiki/candidates/<id>.json when compile is run with --review.
 */
export interface ReviewCandidate {
  /** Exclusive reviewed-answer discriminator and proposal audit metadata. */
  candidateKind?: ValidatedAnswerKind;
  citationManifest?: AnswerCitationManifest;
  /** Stable identifier used by the review CLI commands. */
  id: string;
  /** Human-readable concept title. */
  title: string;
  /** Filename slug that the page would be written to. */
  slug: string;
  /** Short summary copied from the LLM extraction. */
  summary: string;
  /** Source filenames that contributed to this candidate. */
  sources: string[];
  /** Full page content (frontmatter + body) ready to be written verbatim. */
  body: string;
  /** ISO timestamp recorded when the candidate was generated. */
  generatedAt: string;
  /** Whether this candidate was policy-held or explicitly forced by --review. */
  reviewMode: ReviewMode;
  /** Structured reasons the candidate is awaiting review. */
  heldReasons: HeldReason[];
  /**
   * Wiki subdir the approved page is written to; defaults to concepts.
   * OKF query docs set `queries` to round-trip back into the right subdir.
   */
  targetDirectory?: "concepts" | "queries";
  /**
   * Typed entity directory the approved page routes to under a configurable
   * profile (e.g. `"papers"`). Phase-2 typed-target metadata; OMITTED for
   * default-profile candidates.
   */
  targetEntityType?: string;
  /**
   * Trust Guard decision attached to this candidate at generation time, so
   * reviewers see how the write was routed. Phase-2 typed-target metadata;
   * OMITTED for default-profile candidates.
   */
  trustDecision?: TrustDecision;
  /** Original OKF bundle-relative path, for imported candidates. */
  okfPath?: string;
  /**
   * SHA-256 (hex) of the TARGET page's content captured when this candidate was
   * proposed — a stale-state guard for a candidate that UPDATES an existing page
   * (e.g. a `lint --fix-propose` repair). At approval the live target is
   * re-hashed and the write is refused if it no longer matches, so a page edited
   * since the proposal is never clobbered. OMITTED for candidates that create a
   * new page or carry no pre-image expectation.
   */
  expectedTargetHash?: string;
  /**
   * The complementary CLOSED precondition: the proposal expected NO page at the
   * target. At approval the write is refused if a page now exists (created since
   * the proposal), so a create-after-proposal never blind-overwrites. Mutually
   * exclusive with {@link expectedTargetHash}; omitted when the candidate carries
   * no precondition at all.
   */
  expectTargetAbsent?: boolean;
  /**
   * Set when a person's edit of the live page made an earlier proposal for it stale
   * and nobody has approved or rejected the proposal since. A compile that replaces
   * the proposal carries the marker over, and no compile writes that page live while
   * a marked proposal is pending. Only approving or rejecting clears it.
   */
  unresolvedEdit?: true;
  /** Host-authored provenance for connector-fetched candidates. */
  connectorProvenance?: ConnectorProvenance;
  /** Confidence parsed from the generated page frontmatter, for review display. */
  confidence?: number;
  /** True when the generated page frontmatter declares contradictions. */
  contradicted?: boolean;
  /**
   * Per-source incremental-state snapshots captured at compile time.
   *
   * Approving the candidate persists these into `.llmwiki/state.json` so the
   * source files are marked compiled and won't be reprocessed on the next
   * `compile` run. Without this, approved candidates would silently
   * regenerate on every subsequent compile.
   */
  sourceStates?: Record<string, SourceState>;
  /**
   * Digest of the prompt modifiers this candidate was GENERATED under — see
   * `promptModifiersDigest` in compiler/prompt-modifiers.ts.
   *
   * Compile skips a source whose pending candidate already covers it, which is
   * only true when that candidate was produced under the same selection. The
   * source hash alone cannot say so: the bytes are identical across a modifier
   * change while the candidate's wording is stale. Absent on candidates written
   * before this was recorded, and read as "none selected" like the state field.
   */
  promptModifiers?: string;
  /**
   * Schema lint violations detected at candidate-generation time.
   *
   * Populated when the candidate body violates a schema rule (e.g. fewer
   * wikilinks than the kind's `minWikilinks` requires). Only set when at
   * least one violation exists — absent when the candidate is clean.
   * `review show` surfaces these so reviewers see failures before approving.
   */
  schemaViolations?: import("../linter/types.js").LintResult[];
  /**
   * Provenance lint violations detected at candidate-generation time.
   *
   * Covers malformed claim citations (`^[file.md:abc]`), out-of-bounds
   * line spans, and citations referencing source files that don't exist.
   * Surfaced in `review show` next to schema violations so reviewers
   * catch citation issues before approving — these used to only show up
   * on the next normal `compile` after the page was already promoted.
   */
  provenanceViolations?: import("../linter/types.js").LintResult[];
}

/** A single chunk citation surfaced as part of a query result. */
export interface ChunkCitation {
  /**
   * Qualified parent-page id (`<namespace>/<part>`) — keeps same-slug chunks
   * (`concepts/foo` vs `papers/foo`) distinct in provenance/reasoning/debug.
   */
  pageId: PageId;
  slug: string;
  title: string;
  chunkIndex: number;
  score: number;
  text: string;
}

/** Diagnostic snapshot of how the retrieval pipeline picked context. */
export interface RetrievalDebug {
  /** Pages selected after collapsing chunks to their parent qualified pageId. */
  pages: Array<{ pageId: PageId; score: number }>;
  /** Top-ranked chunks before the page-collapse step. */
  chunks: ChunkCitation[];
  /** True when chunk-level entries drove the selection (vs. page-level fallback). */
  usedChunks: boolean;
  /** True when reranking reordered the initial semantic ranking. */
  reranked: boolean;
}

/** A structured warning surfaced in a {@link QueryResult} (S6). */
export interface QueryWarning {
  code: string;
  message: string;
}

/** Structured result returned by the query pipeline. */
export interface QueryResult {
  answer: string;
  /**
   * Link diagnostics, not factual support. Omitted when collection fails (or by
   * older producers); an available report with no recognized links has citations: [].
   */
  answerCitations?: AnswerCitationReport;
  /** Fresh reviewed proposal identity; staging does not set saved. */
  candidateId?: string;
  /** Requested publication was refused; the generated answer remains available. */
  publicationRefusal?: {
    code: "pending" | "broken" | "unavailable" | "profile-disabled";
    targets: string[];
    message: string;
  };
  /**
   * Legacy DERIVED display field: the bare page-part of each selected
   * {@link pageIds} entry (via `slugFromPageId`). Kept populated for back-compat
   * with consumers that read slugs; prefer {@link pageIds}/{@link refs} as the
   * canonical, collision-free identity (a typed `papers/foo` and a concept `foo`
   * share the slug `foo` but are DISTINCT pageIds).
   */
  selectedPages: string[];
  /**
   * Canonical qualified ids the answer was grounded on (`<namespace>/<part>`),
   * deduped and order-preserved. Carries the typed namespace so a `papers/foo`
   * hit grounds on `wiki/papers/foo.md`, never `wiki/concepts/foo.md`.
   */
  pageIds: PageId[];
  /** The selected page refs (qualified id + slug + title + selection kind). */
  refs: SelectedPageRef[];
  reasoning: string;
  saved?: string;
  /** Populated when the query was run in debug mode. */
  debug?: RetrievalDebug;
  /**
   * Degrade warnings surfaced in the result payload (S6) rather than only
   * logged: an outdated (non-v3) or unavailable index degrades query to
   * lexical/index selection (`embedding-index-outdated`), a failing embed call
   * degrades to the same fallback (`embedding-degraded`), and a selected page
   * that could not be hydrated into the prompt is dropped from the identity
   * fields (`page-hydration-dropped`). Omitted (key absent) when there are no
   * warnings, so a healthy query is unchanged.
   */
  warnings?: QueryWarning[];
}

/** Source type tag persisted in frontmatter to describe the ingest origin. */
export type SourceType = "web" | "file" | "image" | "pdf" | "transcript";

/** Outcome of a source write: a new file, a content change, or a no-op. */
export type WriteStatus = "created" | "updated" | "unchanged";

/** Structured result returned by the ingest pipeline. */
export interface IngestResult {
  filename: string;
  charCount: number;
  truncated: boolean;
  source: string;
  /** Detected source type; undefined for legacy results produced before this field was added. */
  sourceType?: SourceType;
  /** Whether the source file was created, updated (content changed), or unchanged (no-op). */
  writeStatus: WriteStatus;
}

/**
 * A single source span pointing back into ingested source text.
 * Spans are inclusive on both ends and 1-indexed when referring to lines,
 * mirroring the way humans cite editor line numbers.
 */
export interface SourceSpan {
  /** Source filename (e.g. `paper.md`) — always relative to `sources/`. */
  file: string;
  /** Optional inclusive line range; `start` and `end` may be equal. */
  lines?: { start: number; end: number };
}

/**
 * A claim-level citation parsed from a `^[file.md:42-58]` or
 * `^[file.md#L42-L58]` marker. The plain `^[file.md]` form parses with
 * `spans[i].lines` undefined, preserving paragraph-level provenance.
 */
export interface ClaimCitation {
  /** Raw text inside the brackets, useful for diagnostics. */
  raw: string;
  /** One or more source spans contributed by this marker. */
  spans: SourceSpan[];
}
