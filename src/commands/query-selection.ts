/**
 * Page-selection half of the `llmwiki query` pipeline (Step 1).
 *
 * Extracted from `commands/query.ts` (which keeps the answer-generation half)
 * so each file stays within the size budget. Exposes {@link selectRelevantPages},
 * which picks relevant pages through the v3 read pipeline: chunk-aware
 * pre-filter when available, then page-level embeddings, then an LLM fallback
 * over LIVE, surface-eligible, pageId-keyed candidates.
 *
 * An ordinary chunk pre-filter failure falls through to page-level retrieval.
 * Page-level failures fall back with an `embedding-degraded` warning unless
 * strict handling is requested. Accounting failures always propagate.
 *
 * Disk access: {@link selectRelevantPages} loads the profile, the embedding
 * store and the journal warning from the project, then reads live pages through
 * the local-disk `LivePageReads`. {@link selectRelevantPagesFrom} takes those
 * three loaded values and a `LivePageReads` instead. Both narrow the store to
 * the page scope exactly once and then run the same private selection.
 */

import { compilerModelScope, CompilerOperationError } from "../sdk/compiler-model-scope.js";
import { isShardedView } from "../vectors/store.js";
import * as output from "../utils/output.js";
import { UsageAccountingError } from "../providers/usage.js";
import type { ChunkEmbeddingEntry } from "../utils/embeddings.js";
import {
  loadEmbeddingsForSearch,
  findRelevantChunksV3From,
  findRelevantPagesV3From,
} from "../utils/embeddings-load.js";
import { diskLivePageReads, type LivePageReads } from "../utils/page-registry.js";
import { loadProfile } from "../profile/load.js";
import { rerankWithBm25 } from "../utils/retrieval.js";
import { journalHealthWarning } from "../trust/journal-health-warning.js";
import {
  selectFallbackRefsFrom,
  withStaleWarning,
  type LoadedSearchInputs,
  type SelectedPageRef,
  type SearchWarning,
  type RetrievalOptions,
} from "../search/retrieval.js";
import type { PageId } from "../utils/page-id.js";
import { selectPages } from "./page-selection.js";
import {
  applyQueryPageLimit,
  keepQueryChunks,
  limitModelPicks,
  queryPageLimitCostWarnings,
  queryPoolSizes,
  resolveQueryPageLimit,
} from "./query-page-limit.js";
import type { ChunkCitation, QueryWarning, RetrievalDebug } from "../utils/types.js";

/** {@link RetrievalOptions} plus the settings only a query has. */
export interface QuerySelectionOptions extends RetrievalOptions {
  /** Most pages to ground the answer on; omitted = the configured limit. */
  pageLimit?: number;
}

/** Refuse stale vector evidence before selection or answer can spend another effect. */
function refuseStaleWhenStrict(stalePageIds: readonly PageId[]): void {
  const scope = compilerModelScope();
  if (scope?.kind === "query" && stalePageIds.length > 0) {
    scope.refuse(new CompilerOperationError("retrieval_index_outdated"));
  }
}

/**
 * Render candidate pages in the bullet format selectPages() consumes, keyed by
 * each candidate's QUALIFIED `pageId` (NOT bare slug) so same-slug pages
 * (`concepts/foo` vs `papers/foo`) stay distinct keys and the LLM returns the
 * `namespace/slug` token verbatim — mirrors `selectFallbackRefs`'s renderer.
 */
function buildFilteredIndex(
  candidates: Array<{ pageId: PageId; title: string; summary: string }>,
): string {
  return candidates
    .map((entry) => `- **${entry.pageId}**: ${entry.title} — ${entry.summary}`)
    .join("\n");
}

/** Outcome of Step 1: the refs, chunks, and warnings the answer step consumes. */
export interface SelectedPages {
  /** Canonical qualified refs the answer grounds on (pageId-keyed). */
  refs: SelectedPageRef[];
  reasoning: string;
  /** Chunk citations driving the selection — empty when chunk store is absent. */
  chunks: ChunkCitation[];
  /** Debug snapshot of the retrieval pipeline (only populated in debug mode). */
  debug?: RetrievalDebug;
  /** Embedding-load degrade, journal-health (S6) and page-limit warnings; surfaced in the QueryResult. */
  warnings: QueryWarning[];
}

/**
 * The loaded store narrowed to `pageScope` (D-GROUNDING-SCOPE): page entries and chunks
 * outside the scope are dropped BEFORE any ranking, so an in-scope page can never be
 * crowded out of the top-k by one the caller is not allowed to ground on. No scope
 * returns the outcome untouched.
 */
function narrowToScope(
  outcome: Awaited<ReturnType<typeof loadEmbeddingsForSearch>>, pageScope: readonly string[] | undefined,
): Awaited<ReturnType<typeof loadEmbeddingsForSearch>> {
  if (pageScope === undefined || !outcome.store) return outcome;
  const allowed = new Set(pageScope);
  const store = outcome.store;
  if (isShardedView(store)) return { ...outcome, store: { ...store, scope: allowed } };
  return {
    ...outcome,
    store: {
      ...store,
      entries: store.entries.filter((entry) => allowed.has(entry.pageId)),
      ...(store.chunks === undefined ? {} : { chunks: store.chunks.filter((chunk) => allowed.has(chunk.pageId)) }),
    },
  };
}

/**
 * Pick relevant pages through the v3 read pipeline: chunk-aware pre-filter when
 * available, then page-level embeddings, then an LLM fallback over LIVE,
 * surface-eligible, pageId-keyed candidates (opted-out typed pages never reach
 * the selector). A degraded (non-v3 / unavailable) store carries its warning
 * through to the result (S6).
 */
export async function selectRelevantPages(
  root: string,
  question: string,
  debug: boolean,
  pageScope?: readonly string[],
  options: QuerySelectionOptions = {},
): Promise<SelectedPages> {
  const profile = await loadProfile(root);
  const embeddings = narrowToScope(await loadEmbeddingsForSearch(root), pageScope);
  const journalWarning = await journalHealthWarning(root);
  return selectScopedPages(diskLivePageReads(root), { profile, embeddings, journalWarning }, question, debug, pageScope, options);
}

/**
 * {@link selectRelevantPages} over already-loaded inputs, with every live page
 * read made through `pages`. The loaded store is narrowed to `pageScope` here,
 * once, before any lookup. Nothing here loads the profile, the store or the
 * journal: those stay with the caller.
 *
 * @param pages - Where live pages are read from.
 * @param inputs - The profile, embedding store outcome and journal warning.
 */
export async function selectRelevantPagesFrom(
  pages: LivePageReads,
  inputs: LoadedSearchInputs,
  question: string,
  debug: boolean,
  pageScope?: readonly string[],
  options: QuerySelectionOptions = {},
): Promise<SelectedPages> {
  const embeddings = narrowToScope(inputs.embeddings, pageScope);
  return selectScopedPages(pages, { ...inputs, embeddings }, question, debug, pageScope, options);
}

/**
 * The one selection both forms share. `inputs.embeddings` is ALREADY narrowed to
 * `pageScope`; the scope is still passed on because the fallback needs it.
 */
async function selectScopedPages(
  pages: LivePageReads,
  inputs: LoadedSearchInputs,
  question: string,
  debug: boolean,
  pageScope: readonly string[] | undefined,
  options: QuerySelectionOptions,
): Promise<SelectedPages> {
  // Resolved before any provider request, so an unusable setting costs nothing.
  const limit = resolveQueryPageLimit(options.pageLimit);
  const { profile, embeddings: outcome, journalWarning } = inputs;
  // A pending/unavailable compile journal applies to the whole answer regardless
  // of which retrieval branch wins, so fold it into the base warnings ONCE. An
  // ok journal contributes nothing, so a healthy query's warnings are unchanged.
  const base: SearchWarning[] = journalWarning ? [journalWarning, ...outcome.warnings] : outcome.warnings;
  // Degrade warnings raised by THIS selection (e.g. a failed page-level embed).
  const degradeWarnings: SearchWarning[] = [];
  // Stale entries dropped by EITHER read path are accumulated here and folded
  // into the final warnings, so the all-stale/zero-hits fallback still surfaces
  // `embedding-entry-stale` (a read-path signal regardless of hit count).
  const stalePageIds: PageId[] = [];
  const enrich = (sel: SelectedPages): SelectedPages => ({
    ...sel,
    warnings: [
      ...withStaleWarning([...base, ...degradeWarnings], stalePageIds),
      ...queryPageLimitCostWarnings(limit),
      ...sel.warnings,
    ],
  });

  if (outcome.store) {
    const chunkSelection = await trySelectViaChunks(pages, outcome.store, question, { debug, limit }, profile, stalePageIds);
    refuseStaleWhenStrict(stalePageIds);
    if (chunkSelection) return enrich(chunkSelection);
    const candidates = await tryFindRelevantPages(pages, outcome.store, question, profile, { ...options, pageLimit: limit });
    stalePageIds.push(...candidates.stalePageIds);
    refuseStaleWhenStrict(stalePageIds);
    if (candidates.warning) degradeWarnings.push(candidates.warning);
    if (candidates.hits.length > 0) return enrich(await selectFromCandidates(question, candidates.hits, limit));
  }

  if (compilerModelScope()?.kind === "query") {
    return enrich({ refs: [], reasoning: "No embedding hits.", chunks: [], warnings: [] });
  }
  const { refs, reasoning } = await selectFallbackRefsFrom(pages, question, "search", profile, pageScope, limit);
  return enrich({ ...limitModelPicks(refs, limit), reasoning, chunks: [] });
}

/** Page-level candidate hits plus the warning recorded when embedding failed. */
interface PageLookup {
  hits: Awaited<ReturnType<typeof findRelevantPagesV3From>>["hits"];
  stalePageIds: PageId[];
  warning?: SearchWarning;
}

/**
 * Degrade an ordinary page-level embedding error unless `throw` is requested.
 * Accounting failures always propagate; recovery is reported as data.
 */
async function tryFindRelevantPages(
  pages: LivePageReads,
  store: NonNullable<Awaited<ReturnType<typeof loadEmbeddingsForSearch>>["store"]>,
  question: string,
  profile: Awaited<ReturnType<typeof loadProfile>>,
  options: RetrievalOptions & { pageLimit: number },
): Promise<PageLookup> {
  const { pageCandidates } = queryPoolSizes(options.pageLimit);
  try {
    return await findRelevantPagesV3From(pages, store, "search", question, pageCandidates, profile);
  } catch (err) {
    if (err instanceof UsageAccountingError || options.embeddingFailure === "throw") throw err;
    const message = err instanceof Error ? err.message : String(err);
    return {
      hits: [],
      stalePageIds: [],
      warning: {
        code: "embedding-degraded",
        message: `Page-level embedding failed (${message}); degraded to LLM/index fallback selection.`,
      },
    };
  }
}

/**
 * Run LLM selection over a filtered candidate index built from page-level hits.
 * Candidates are rendered AND resolved by their qualified `pageId`, so a typed
 * page keeps its namespace and same-slug pages never collapse. A returned token
 * that is not a KNOWN candidate pageId is DROPPED — never fabricated into
 * `concepts/<token>` — mirroring `selectFallbackRefs`.
 */
async function selectFromCandidates(
  question: string,
  hits: Array<{ pageId: PageId; slug: string; title: string; summary: string }>,
  limit: number,
): Promise<SelectedPages> {
  const filteredIndex = buildFilteredIndex(hits);
  const { pages: rawTokens, reasoning } = await selectPages(question, filteredIndex, limit);
  const byPageId = new Map(hits.map((h) => [h.pageId, h]));
  const known = rawTokens
    .map((token) => byPageId.get(token as PageId))
    .filter((hit): hit is (typeof hits)[number] => hit !== undefined)
    .map((hit) => ({ pageId: hit.pageId, slug: hit.slug, title: hit.title, kind: "page" as const }));
  return { ...limitModelPicks(known, limit), reasoning, chunks: [] };
}

/**
 * Attempt chunk-level retrieval + reranking against the loaded v3 store. Returns
 * null when no chunk hits exist (caller falls back to page-level retrieval). Any
 * stale entries the chunk read dropped are pushed onto `stalePageIds` (even when
 * this returns null) so the caller can surface `embedding-entry-stale`.
 */
async function trySelectViaChunks(
  pages: LivePageReads,
  store: NonNullable<Awaited<ReturnType<typeof loadEmbeddingsForSearch>>["store"]>,
  question: string,
  { debug, limit }: { debug: boolean; limit: number },
  profile: Awaited<ReturnType<typeof loadProfile>>,
  stalePageIds: PageId[],
): Promise<SelectedPages | null> {
  const ranked = await tryFindRelevantChunks(pages, store, question, profile, queryPoolSizes(limit).chunkCandidates);
  stalePageIds.push(...ranked.stalePageIds);
  if (ranked.chunks.length === 0) return null;

  const reranked = rerankWithBm25(
    question,
    ranked.chunks.map(({ chunk, pageId, score }) => ({ text: chunk.text, baseScore: score, chunk, pageId })),
  );
  const kept = keepQueryChunks(reranked, limit);
  const reorderingHappened = wasReordered(ranked.chunks, kept.map((k) => k.candidate.chunk));
  const chunkCitations = toChunkCitations(kept);
  // Retrieval ranked these, not the model, so a page past the limit is not a
  // dropped pick and raises no warning.
  const refs = applyQueryPageLimit(collapseToRefs(kept), limit);
  const reasoning = buildChunkReasoning(chunkCitations, refs);

  return {
    refs,
    reasoning,
    chunks: chunkCitations,
    warnings: [],
    debug: debug ? buildDebug(chunkCitations, refs, reorderingHappened) : undefined,
  };
}

/** Detect whether reranking actually changed the chunk order. */
function wasReordered(
  before: Array<{ chunk: ChunkEmbeddingEntry }>,
  after: ChunkEmbeddingEntry[],
): boolean {
  const limit = Math.min(before.length, after.length);
  for (let i = 0; i < limit; i++) {
    if (before[i].chunk !== after[i]) return true;
  }
  return false;
}

/** A reranked chunk candidate, carrying its parent page's qualified id. */
interface RankedChunk {
  candidate: { chunk: ChunkEmbeddingEntry; pageId: PageId };
  score: number;
}

/** Convert reranked candidates into citation records consumed downstream. */
function toChunkCitations(ranked: RankedChunk[]): ChunkCitation[] {
  return ranked.map(({ candidate, score }) => ({
    pageId: candidate.pageId,
    slug: candidate.chunk.slug,
    title: candidate.chunk.title,
    chunkIndex: candidate.chunk.chunkIndex,
    score,
    text: candidate.chunk.text,
  }));
}

/**
 * Collapse reranked chunks down to a deduplicated list of parent page REFS,
 * keyed by qualified `pageId` (NOT bare slug) so a typed `papers/foo` chunk and
 * a concept `foo` chunk stay distinct. First-seen order is preserved.
 */
function collapseToRefs(ranked: RankedChunk[]): SelectedPageRef[] {
  const refs: SelectedPageRef[] = [];
  const seen = new Set<PageId>();
  for (const { candidate } of ranked) {
    if (seen.has(candidate.pageId)) continue;
    seen.add(candidate.pageId);
    refs.push({ pageId: candidate.pageId, slug: candidate.chunk.slug, title: candidate.chunk.title, kind: "chunk" });
  }
  return refs;
}

/** Human-readable reasoning trail for the chunk-driven selection. */
function buildChunkReasoning(chunks: ChunkCitation[], refs: SelectedPageRef[]): string {
  const top = chunks.slice(0, refs.length);
  const summary = top.map((c) => `${c.pageId}#${c.chunkIndex} (${c.score.toFixed(3)})`).join(", ");
  return `Selected ${refs.length} page(s) from ${chunks.length} reranked chunks: ${summary}`;
}

/** Snapshot used by debug mode — pure data, no side-effects. */
function buildDebug(
  chunks: ChunkCitation[],
  refs: SelectedPageRef[],
  reranked: boolean,
): RetrievalDebug {
  const bestPerPage = new Map<PageId, number>();
  for (const c of chunks) {
    const prev = bestPerPage.get(c.pageId);
    if (prev === undefined || c.score > prev) bestPerPage.set(c.pageId, c.score);
  }
  return {
    pages: refs.map((ref) => ({ pageId: ref.pageId, score: bestPerPage.get(ref.pageId) ?? 0 })),
    chunks,
    usedChunks: true,
    reranked,
  };
}

/** Reranker-ready chunk candidates plus the ids the chunk read dropped as stale. */
interface ChunkLookup {
  chunks: Array<{ chunk: ChunkEmbeddingEntry; pageId: PageId; score: number }>;
  stalePageIds: PageId[];
}

/**
 * Chunk-level candidate lookup over the v3 store. Adapts each
 * live-rehydrated {@link findRelevantChunksV3From} hit to the chunk-entry shape the
 * BM25 reranker consumes (its `title` is the slug — query provenance shows the
 * slug, not the title) and forwards the read's `stalePageIds` so the caller can
 * surface `embedding-entry-stale`. Ordinary provider failures degrade to an empty
 * list; accounting and strict operation failures propagate before page-level retrieval.
 */
async function tryFindRelevantChunks(
  pages: LivePageReads,
  store: NonNullable<Awaited<ReturnType<typeof loadEmbeddingsForSearch>>["store"]>,
  question: string,
  profile: Awaited<ReturnType<typeof loadProfile>>,
  candidates: number,
): Promise<ChunkLookup> {
  try {
    const { hits, stalePageIds } = await findRelevantChunksV3From(pages, store, "search", question, candidates, profile);
    return { chunks: hits.map((hit) => ({ chunk: toChunkEntry(hit), pageId: hit.pageId, score: hit.score })), stalePageIds };
  } catch (err) {
    if (err instanceof UsageAccountingError || compilerModelScope()?.kind === "query") throw err;
    const message = err instanceof Error ? err.message : String(err);
    output.status("!", output.dim(`Chunk pre-filter unavailable (${message}); falling back.`));
    return { chunks: [], stalePageIds: [] };
  }
}

/** Project a v3 chunk hit onto the chunk-entry shape the reranker/citations use. */
function toChunkEntry(hit: { slug: string; chunkIndex: number; text: string; contentHash: string }): ChunkEmbeddingEntry {
  return {
    slug: hit.slug,
    title: hit.slug,
    chunkIndex: hit.chunkIndex,
    contentHash: hit.contentHash,
    text: hit.text,
    vector: [],
    updatedAt: "",
  };
}
