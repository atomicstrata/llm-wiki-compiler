/**
 * @file src/utils/embeddings-remove.ts
 * @description Take pages out of the saved vector store, and do nothing else.
 *
 * The ordinary refresh also embeds pages that have no vector yet and rebuilds
 * the store when the embedding model changed, so it can call a provider and
 * can stop with the vectors still in place. Removing a source must do neither:
 * the other records and the store's model stamps are written back as they were,
 * whichever model is configured now.
 */

import path from "node:path";
import { openLeafForSync } from "./atomic-write-durability.js";
import { fsyncConfinedDirectory, unlinkConfinedLeafDurable } from "./confined-delete.js";
import { EMBEDDINGS_BINARY_FILE, EMBEDDINGS_FILE, PENDING_EMBEDDINGS_FILE, QUARANTINED_EMBEDDINGS_FILE } from "./constants.js";
import { STORE_VERSION, writeEmbeddingStore, type EmbeddingStoreV3 } from "./embeddings-store.js";
import { diskStoredEmbeddingReads, readStoredEmbeddings } from "./embeddings-storage.js";
import { assertEmbeddingStoreValid } from "./embeddings-validate.js";
import type { PageId } from "./page-id.js";
import { loadPendingEmbeddings, writePendingEmbeddings } from "./pending-embeddings.js";

/** Takes the given pages out of the store, and out of the lists of pages waiting to be embedded. */
export type RemovePageVectors = (pages: ReadonlySet<PageId>) => Promise<void>;

/**
 * Read the store at `root` and return the step that takes pages out of it.
 * Reading first lets a caller refuse before it has changed anything.
 *
 * @throws When a store exists but cannot be read, or has an older format: its records cannot be told apart by page.
 */
export async function openPageVectorRemoval(root: string): Promise<RemovePageVectors> {
  const read = await readStoredEmbeddings(root);
  if (read.kind === "absent") return (pages) => forgetPendingWork(root, pages);
  if (read.kind !== "parsed" || read.parsed.version !== STORE_VERSION) {
    throw new Error("the saved vectors cannot be read or have an older format, so pages cannot be taken out of them; nothing was removed. Run a compile with embeddings first, or delete the saved vectors, then try again");
  }
  assertEmbeddingStoreValid(read.parsed.store);
  const store = read.parsed.store as unknown as EmbeddingStoreV3;
  return async (pages) => {
    const stays = ({ pageId }: { pageId: PageId }): boolean => !pages.has(pageId);
    const entries = store.entries.filter(stays);
    const chunks = store.chunks?.filter(stays);
    if (entries.length !== store.entries.length || chunks?.length !== store.chunks?.length) {
      await writeEmbeddingStore(root, { ...store, entries, chunks });
    }
    await dropSupersededJson(root);
    await forgetPendingWork(root, pages);
  };
}

/**
 * Once vectors are saved as `embeddings.bin`, an `embeddings.json` from before is never read or updated, so it would keep the pages.
 * The binary file and its name are forced to disk first: an ordinary save does not wait for that, and until then a power cut could
 * leave neither file whole.
 */
export async function dropSupersededJson(root: string): Promise<void> {
  const reads = diskStoredEmbeddingReads(root);
  const dir = await reads.resolvePrivateDir();
  if (dir === null || (await reads.leafKind(dir, path.basename(EMBEDDINGS_FILE))) === "absent") return;
  if ((await reads.leafKind(dir, path.basename(EMBEDDINGS_BINARY_FILE))) === "absent") return;
  await syncLeaf(path.join(dir, path.basename(EMBEDDINGS_BINARY_FILE)));
  await fsyncConfinedDirectory(root, path.dirname(path.join(root, EMBEDDINGS_FILE)));
  await unlinkConfinedLeafDurable(root, path.join(root, EMBEDDINGS_FILE), path.dirname(path.join(root, EMBEDDINGS_FILE)));
}

/** Force one file's bytes to disk. Anything but a regular file is refused: a directory can be synced too, and holds no vectors. */
async function syncLeaf(leaf: string): Promise<void> {
  const handle = await openLeafForSync(leaf);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`not a regular file: ${leaf}`);
    await handle.sync();
  }
  finally { await handle.close(); }
}

/** Drop the pages from the two lists of embedding work left to retry; a page's id is made from its title. */
async function forgetPendingWork(root: string, pages: ReadonlySet<PageId>): Promise<void> {
  for (const file of [PENDING_EMBEDDINGS_FILE, QUARANTINED_EMBEDDINGS_FILE] as const) {
    const entries = await loadPendingEmbeddings(root, file);
    const kept = entries.filter(({ pageId }) => !pages.has(pageId));
    if (kept.length !== entries.length) await writePendingEmbeddings(root, kept, file);
  }
}
