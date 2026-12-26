/**
 * @file test/fixtures/query-page-limit.ts
 * @description Projects for the query page-limit tests: ten concept pages behind
 * each of the three selection routes (chunk store, page-only store, and no
 * embeddings at all).
 */

import path from "path";
import { writePage } from "./write-page.js";
import { hashChunkText, splitIntoChunks } from "../../src/utils/retrieval.js";
import { chunkOf, mockQueryVector, pageEntryOf, seedTypedProject, writeChunkStore, writePageStore } from "./typed-grounding.js";

/** Which selection route a project exercises. */
export type SelectionRoute = "chunks" | "page embeddings" | "no embeddings";

export const SELECTION_ROUTES: SelectionRoute[] = ["chunks", "page embeddings", "no embeddings"];

/** The routes where the model picks the pages, so picks can be dropped. */
export const MODEL_PICK_ROUTES: SelectionRoute[] = ["page embeddings", "no embeddings"];

/** The ids of the first `count` seeded concept pages. */
export const limitPageIds = (count: number): string[] => Array.from({ length: count }, (_, i) => `concepts/page-${i}`);

/** The ids of the ten pages a project seeds by default. */
export const LIMIT_PAGE_IDS = limitPageIds(10);

/** Seed `count` pages and the store that sends a query down `route`. */
export async function pageLimitProject(route: SelectionRoute, count = LIMIT_PAGE_IDS.length): Promise<string> {
  const root = await seedTypedProject("qlimit", "seed", "SEED body.");
  const ids = limitPageIds(count);
  const slugs = ids.map((id) => id.slice("concepts/".length));
  for (const slug of slugs) {
    await writePage(path.join(root, "wiki/concepts"), slug, { title: slug, summary: "s" }, `${slug} body.`);
  }
  if (route === "chunks") {
    await writeChunkStore(root, ids.map((id, i) => chunkOf(id, `${slugs[i]} body.`, [1, 0])));
  } else {
    const entries = route === "page embeddings" ? ids.map((id, i) => pageEntryOf(id, slugs[i], "s", [1, 0])) : [];
    await writePageStore(root, entries);
  }
  mockQueryVector([1, 0]);
  return root;
}

/** A paragraph long enough to be a chunk of its own. */
const paragraph = (label: string): string => `${label} ${"filler words ".repeat(60)}`.trim();

/**
 * Five long pages of ten chunks each, ranked above thirty one-chunk pages, so
 * the long pages alone fill the chunk pool a query keeps.
 */
export async function longPageProject(): Promise<string> {
  const root = await seedTypedProject("qlong", "seed", "SEED body.");
  const chunks = [];
  for (const [i, id] of limitPageIds(35).entries()) {
    const slug = id.slice("concepts/".length);
    const long = i < 5;
    const body = Array.from({ length: long ? 10 : 1 }, (_, n) => paragraph(`${slug}-${n}`)).join("\n\n");
    await writePage(path.join(root, "wiki/concepts"), slug, { title: slug, summary: "s" }, body);
    const vector = long ? [1, 0] : [1, 0.5];
    chunks.push(...splitIntoChunks(body).map((text, chunkIndex) => ({
      ...chunkOf(id, body, vector), chunkIndex, contentHash: hashChunkText(text),
    })));
  }
  await writeChunkStore(root, chunks);
  mockQueryVector([1, 0]);
  return root;
}
