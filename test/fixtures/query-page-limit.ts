/**
 * @file test/fixtures/query-page-limit.ts
 * @description Projects for the query page-limit tests: ten concept pages behind
 * each of the three selection routes (chunk store, page-only store, and no
 * embeddings at all).
 */

import path from "path";
import { writePage } from "./write-page.js";
import { chunkOf, mockQueryVector, pageEntryOf, seedTypedProject, writeChunkStore, writePageStore } from "./typed-grounding.js";

/** Which selection route a project exercises. */
export type SelectionRoute = "chunks" | "page embeddings" | "no embeddings";

export const SELECTION_ROUTES: SelectionRoute[] = ["chunks", "page embeddings", "no embeddings"];

/** The routes where the model picks the pages, so picks can be dropped. */
export const MODEL_PICK_ROUTES: SelectionRoute[] = ["page embeddings", "no embeddings"];

/** The ids of the ten seeded concept pages. */
export const LIMIT_PAGE_IDS = Array.from({ length: 10 }, (_, i) => `concepts/page-${i}`);

/** Seed the ten pages and the store that sends a query down `route`. */
export async function pageLimitProject(route: SelectionRoute): Promise<string> {
  const root = await seedTypedProject("qlimit", "seed", "SEED body.");
  const slugs = LIMIT_PAGE_IDS.map((id) => id.slice("concepts/".length));
  for (const slug of slugs) {
    await writePage(path.join(root, "wiki/concepts"), slug, { title: slug, summary: "s" }, `${slug} body.`);
  }
  if (route === "chunks") {
    await writeChunkStore(root, LIMIT_PAGE_IDS.map((id, i) => chunkOf(id, `${slugs[i]} body.`, [1, 0])));
  } else {
    const entries = route === "page embeddings" ? LIMIT_PAGE_IDS.map((id, i) => pageEntryOf(id, slugs[i], "s", [1, 0])) : [];
    await writePageStore(root, entries);
  }
  mockQueryVector([1, 0]);
  return root;
}
