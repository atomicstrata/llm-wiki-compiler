/**
 * @file src/commands/query-page-limit.ts
 * @description The one home of `llmwiki query`'s page limit: resolving the
 * configured value, refusing an unusable one, sizing the candidate pools for it,
 * applying it to resolved page refs, and wording the two warnings it can raise.
 *
 * The limit belongs to `query` only. `search` and MCP `search_pages` do not read
 * it.
 */

import {
  CHUNK_RERANK_KEEP,
  CHUNK_TOP_K,
  EMBEDDING_TOP_K,
  QUERY_CHUNK_CANDIDATES_PER_PAGE,
  QUERY_CHUNK_KEEP_PER_PAGE,
  QUERY_PAGE_CANDIDATES_PER_PAGE,
  QUERY_PAGE_LIMIT,
  QUERY_PAGE_LIMIT_ENV_VAR,
  QUERY_PAGE_LIMIT_MAX,
} from "../utils/constants.js";
import type { PageId } from "../utils/page-id.js";
import type { QueryWarning } from "../utils/types.js";

/** Code of the warning raised when the model picked more pages than were read. */
const PAGES_DROPPED_CODE = "query-pages-dropped";

/** Code of the warning raised when the configured limit is above the default. */
const ABOVE_DEFAULT_CODE = "query-page-limit-above-default";

/**
 * Refuse a page limit that is not an integer from 1 to {@link QUERY_PAGE_LIMIT_MAX}.
 *
 * @param value - The limit to check.
 * @param name - The setting, flag or option it came from, named in the error.
 * @returns The value, unchanged.
 */
export function assertQueryPageLimit(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > QUERY_PAGE_LIMIT_MAX) {
    throw new Error(`${name} must be an integer from 1 to ${QUERY_PAGE_LIMIT_MAX}`);
  }
  return value;
}

/**
 * The page limit for one query: `requested` when given, else
 * `LLMWIKI_QUERY_PAGE_LIMIT`, else the default. A blank setting counts as
 * unset; any other unusable value throws.
 */
export function resolveQueryPageLimit(requested?: number): number {
  if (requested !== undefined) return assertQueryPageLimit(requested, "pageLimit");
  const raw = process.env[QUERY_PAGE_LIMIT_ENV_VAR]?.trim();
  return raw ? assertQueryPageLimit(Number(raw), QUERY_PAGE_LIMIT_ENV_VAR) : QUERY_PAGE_LIMIT;
}

/** How many candidates each embedding route of one query retrieves and keeps. */
export function queryPoolSizes(limit: number): { chunkCandidates: number; chunkKeep: number; pageCandidates: number } {
  return {
    chunkCandidates: Math.max(CHUNK_TOP_K, limit * QUERY_CHUNK_CANDIDATES_PER_PAGE),
    chunkKeep: Math.max(CHUNK_RERANK_KEEP, limit * QUERY_CHUNK_KEEP_PER_PAGE),
    pageCandidates: Math.max(EMBEDDING_TOP_K, limit * QUERY_PAGE_CANDIDATES_PER_PAGE),
  };
}

/**
 * The reranked chunks a query keeps. Long pages can fill every slot, so a limit
 * above the default also keeps the best chunk of each further page until `limit`
 * pages are covered or the candidates run out.
 */
export function keepQueryChunks<T extends { candidate: { pageId: PageId } }>(reranked: readonly T[], limit: number): T[] {
  const { chunkKeep } = queryPoolSizes(limit);
  const kept = reranked.slice(0, chunkKeep);
  if (limit <= QUERY_PAGE_LIMIT) return kept;
  const covered = new Set(kept.map((chunk) => chunk.candidate.pageId));
  for (const chunk of reranked.slice(chunkKeep)) {
    if (covered.size >= limit) break;
    if (covered.has(chunk.candidate.pageId)) continue;
    covered.add(chunk.candidate.pageId);
    kept.push(chunk);
  }
  return kept;
}

/**
 * The first `limit` of the resolved refs. Every query route applies the limit
 * here, after ids that name no page were dropped.
 */
export function applyQueryPageLimit<T>(resolved: readonly T[], limit: number): T[] {
  return resolved.slice(0, limit);
}

/**
 * {@link applyQueryPageLimit} for the routes where the model picks the pages,
 * with a warning when it picked more than are read.
 */
export function limitModelPicks<T>(picks: readonly T[], limit: number): { refs: T[]; warnings: QueryWarning[] } {
  const refs = applyQueryPageLimit(picks, limit);
  if (refs.length === picks.length) return { refs, warnings: [] };
  const raise = limit < QUERY_PAGE_LIMIT_MAX
    ? ` Raise the limit with --pages or ${QUERY_PAGE_LIMIT_ENV_VAR}.`
    : "";
  const message = `The model selected ${picks.length} pages; reading the first ${refs.length}.${raise}`;
  return { refs, warnings: [{ code: PAGES_DROPPED_CODE, message }] };
}

/** The cost warning for a limit above the default; empty at or below it. */
export function queryPageLimitCostWarnings(limit: number): QueryWarning[] {
  if (limit <= QUERY_PAGE_LIMIT) return [];
  const message =
    `The page limit is ${limit}, above the default of ${QUERY_PAGE_LIMIT}. Each extra page is sent to the ` +
    "model as input, so a question can cost more and get closer to the model's context limit.";
  return [{ code: ABOVE_DEFAULT_CODE, message }];
}

/** Whether a warning code reports the page limit rather than degraded retrieval. */
export function isQueryPageLimitWarning(code: string): boolean {
  return code === PAGES_DROPPED_CODE || code === ABOVE_DEFAULT_CODE;
}
