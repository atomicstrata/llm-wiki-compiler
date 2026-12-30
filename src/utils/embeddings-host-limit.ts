/**
 * @file src/utils/embeddings-host-limit.ts
 * @description The size limit a host sets on the binary vector file
 * (`maxEmbeddingBytes`). The file's size follows from the texts and the number
 * of dimensions, so it is known before any text is embedded, and a store that
 * would not fit is refused before the host pays for its vectors.
 */

import { CompilerOperationError, compilerModelScope } from "../sdk/compiler-model-scope.js";
import { binaryStoreBytes } from "./embeddings-binary.js";
import type { CollectedPage } from "./embeddings-collect.js";
import type { EmbeddingStoreV3 } from "./embeddings-store.js";
import { planReembed } from "./embeddings-write.js";
import type { PageId } from "./page-id.js";

/**
 * Refuse the running host operation with `embedding_limit_exceeded` when the
 * binary file would be larger than its limit. Does nothing outside a host
 * operation, or when the host did not ask for the binary form. A store that is
 * not written again is measured by the operation itself, from the file.
 *
 * @param migrated - The records that are kept.
 * @param collected - Every eligible live page.
 * @param reembed - The pages that will be embedded.
 */
export function requireHostRoom(migrated: EmbeddingStoreV3, collected: CollectedPage[], reembed: Set<PageId>): void {
  const host = compilerModelScope();
  if (host?.binaryEmbeddingBytes === undefined) return;
  const { dimensions, fingerprint } = host.models.embedding;
  const plan = planReembed(migrated, collected, reembed);
  // A store without records keeps the number of dimensions it has; the first vectors set it.
  const planned = { ...plan, fingerprint, dimensions: plan.entries.length > 0 ? dimensions : plan.dimensions };
  if (binaryStoreBytes(planned) > host.binaryEmbeddingBytes) host.refuse(new CompilerOperationError("embedding_limit_exceeded"));
}
