/**
 * v3 re-embed pass for the embedding writer (spec §4.5).
 *
 * After {@link migrateEmbeddingStore} content-verifies and re-keys the
 * preservable vectors, this module embeds the pages the migration could not
 * preserve (`reembedPageIds`) plus any explicitly changed pages — keyed by
 * qualified `pageId`. It produces fresh v3 page + chunk records and merges them
 * into the migrated store, replacing any same-`pageId` records.
 *
 * Page and chunk texts are embedded through the SAME batched {@link embedTextBatch}
 * primitive the legacy writer used, so batch sizing, retry/fallback, and
 * integrity validation are unchanged — only the record key (pageId, not slug)
 * and the page `embeddingTextHash` differ.
 */

import { inTurn } from "./answer-pending.js";
import { expectWork } from "./compile-progress.js";
import type { EmbeddingAttemptRecorder } from "./embedding-attempts.js";
import { getEmbeddingProvider } from "./embedding-provider.js";
import { embedWorkItems, makeCountingProvider } from "./embeddings-batch.js";
import type {
  EmbeddingStoreV3,
  PageEmbeddingV3,
  ChunkEmbeddingV3,
} from "./embeddings-store.js";
import type { CollectedPage } from "./embeddings-collect.js";
import type { PageId } from "./page-id.js";
import { recordTime } from "./record-time.js";

/** A flat chunk work item carrying its parent page identity + position. */
interface ChunkWork {
  pageId: PageId;
  title: string;
  chunkIndex: number;
  contentHash: string;
  text: string;
}

/** Telemetry for the embeddings report line. */
export interface ReembedReport {
  pagesEmbedded: number;
  chunksEmbedded: number;
  requests: number;
}

/**
 * Re-embed `reembedIds` against `collected`, returning a v3 store whose page and
 * chunk records for those ids are freshly embedded and merged over `migrated`.
 * Ids absent from `collected` (deleted / ineligible) are skipped — never embedded.
 *
 * @param migrated - The v3 store returned by the migration (preserved vectors).
 * @param collected - Every eligible live page, by pageId.
 * @param reembedIds - The pageIds to (re-)embed this write.
 * @param batchSize - Provider batch size.
 * @param expectedDim - Expected vector dimension (omit on a dimensionless store).
 * @param recorder - Optional attempt accounting for the retry budget.
 */
export async function reembedIntoStore(
  migrated: EmbeddingStoreV3,
  collected: CollectedPage[],
  reembedIds: Set<PageId>,
  batchSize: number,
  expectedDim: number | undefined,
  recorder?: EmbeddingAttemptRecorder,
): Promise<{ store: EmbeddingStoreV3; report: ReembedReport }> {
  const targets = targetsOf(collected, reembedIds);
  const { pageEntries, chunkEntries, report } = await embedTargets(targets, batchSize, expectedDim, recorder);
  const reembedSet = new Set(targets.map((p) => p.pageId));
  return { store: mergeReembedded(migrated, pageEntries, chunkEntries, reembedSet), report };
}

/** The pages to embed, one for each id; an id without a live page is skipped. */
function targetsOf(collected: CollectedPage[], reembedIds: Set<PageId>): CollectedPage[] {
  const byId = new Map(collected.map((p) => [p.pageId, p]));
  return [...reembedIds].map((id) => byId.get(id)).filter((p): p is CollectedPage => Boolean(p));
}

/**
 * The store {@link reembedIntoStore} would return for the same input, with
 * empty vectors in the records it would embed. No text is embedded, so the
 * size of the result can be checked first.
 */
export function planReembed(migrated: EmbeddingStoreV3, collected: CollectedPage[], reembedIds: Set<PageId>): EmbeddingStoreV3 {
  const targets = targetsOf(collected, reembedIds);
  const now = recordTime();
  const pages = targets.map((page) => pageRecord(page, [], now));
  const chunks = buildChunkWork(targets).map((item) => chunkRecord(item, [], now));
  return mergeReembedded(migrated, pages, chunks, new Set(targets.map(({ pageId }) => pageId)));
}

/**
 * Embed `targets` (page and chunk level) through the configured provider in
 * the incumbent batched passes; shared by the whole-store writer above and the
 * piecewise writer of a `local-indexed` project.
 */
export async function embedTargets(
  targets: CollectedPage[], batchSize: number, expectedDim: number | undefined, recorder?: EmbeddingAttemptRecorder,
): Promise<{ pageEntries: PageEmbeddingV3[]; chunkEntries: ChunkEmbeddingV3[]; report: ReembedReport }> {
  const { provider, requestCount } = makeCountingProvider(getEmbeddingProvider());
  const pass = { provider, batchSize, expectedDim, now: recordTime(), recorder };
  const chunkWork = buildChunkWork(targets);
  expectWork("embedding", targets.length + chunkWork.length);
  let pageEntries: PageEmbeddingV3[] = [];
  let chunkEntries: ChunkEmbeddingV3[] = [];
  await inTurn([
    async () => { pageEntries = await embedPageLevel(pass, targets); },
    async () => { chunkEntries = await embedChunkLevel(pass, chunkWork); },
  ], (embed) => embed());
  return { pageEntries, chunkEntries, report: { pagesEmbedded: pageEntries.length, chunksEmbedded: chunkEntries.length, requests: requestCount() } };
}

/** Shared settings for the page and chunk passes of one re-embed. */
interface EmbedPass {
  provider: ReturnType<typeof makeCountingProvider>["provider"];
  batchSize: number;
  expectedDim: number | undefined;
  now: string;
  recorder?: EmbeddingAttemptRecorder;
}

/** Embed the page-level vector for each target, keyed by pageId with its text hash. */
async function embedPageLevel(
  { provider, batchSize, expectedDim, now, recorder }: EmbedPass,
  targets: CollectedPage[],
): Promise<PageEmbeddingV3[]> {
  if (targets.length === 0) return [];
  const pageAt = (i: number) => targets[i]?.pageId;
  const vectors = await embedWorkItems(
    provider, targets, (p) => p.embeddingText, pageAt, "page", batchSize, expectedDim, recorder?.observe(pageAt),
  );
  return targets.map((page, i) => pageRecord(page, vectors[i], now));
}

/** The stored record of one page. */
function pageRecord({ pageId, title, summary, embeddingTextHash }: CollectedPage, vector: number[], updatedAt: string): PageEmbeddingV3 {
  return { pageId, title, summary, embeddingTextHash, vector, updatedAt };
}

/** The stored record of one chunk. */
function chunkRecord({ pageId, title, chunkIndex, contentHash, text }: ChunkWork, vector: number[], updatedAt: string): ChunkEmbeddingV3 {
  return { pageId, title, chunkIndex, contentHash, text, vector, updatedAt };
}

/** Embed every chunk in one shared batch, keyed by (pageId, index). */
async function embedChunkLevel(
  { provider, batchSize, expectedDim, now, recorder }: EmbedPass,
  work: ReturnType<typeof buildChunkWork>,
): Promise<ChunkEmbeddingV3[]> {
  if (work.length === 0) return [];
  const pageAt = (i: number) => work[i]?.pageId;
  const vectors = await embedWorkItems(
    provider, work, (w) => w.text, pageAt, "chunk", batchSize, expectedDim, recorder?.observe(pageAt),
  );
  return work.map((item, i) => chunkRecord(item, vectors[i], now));
}

/** Flatten every target's chunk texts into a deterministic (page, index) work-list. */
function buildChunkWork(targets: CollectedPage[]): ChunkWork[] {
  const work: ChunkWork[] = [];
  for (const page of targets) {
    page.chunkTexts.forEach((text, chunkIndex) => {
      work.push({ pageId: page.pageId, title: page.title, chunkIndex, contentHash: page.chunkContentHashes[chunkIndex], text });
    });
  }
  return work;
}

/**
 * Merge freshly-embedded page/chunk records over the migrated store: drop any
 * preserved record whose pageId was re-embedded this pass, then append the fresh
 * ones. The store dimension is taken from the first available vector.
 */
function mergeReembedded(
  migrated: EmbeddingStoreV3,
  pageEntries: PageEmbeddingV3[],
  chunkEntries: ChunkEmbeddingV3[],
  reembedSet: Set<PageId>,
): EmbeddingStoreV3 {
  const entries = [...migrated.entries.filter((e) => !reembedSet.has(e.pageId)), ...pageEntries];
  const chunks = [...(migrated.chunks ?? []).filter((c) => !reembedSet.has(c.pageId)), ...chunkEntries];
  const dimensions = entries[0]?.vector.length ?? chunks[0]?.vector.length ?? migrated.dimensions;
  return { version: 3, model: migrated.model, dimensions, entries, chunks };
}
