/**
 * @file src/utils/embeddings-page-limit.ts
 * @description The most pages one host compile can make vectors for. A page's
 * vectors are made only once the page is on the list of pending work, and that
 * list is bounded in entries and in bytes. An ordinary compile leaves the rest
 * to later ones. A host operation is all or nothing, so it would end as
 * `compile_incomplete` after every model call was paid for; it is refused as
 * soon as that is certain instead.
 */

import { CompilerOperationError, compilerModelScope } from "../sdk/compiler-model-scope.js";
import type { PageId } from "./page-id.js";
import { fitAdmissions } from "./retry-exclusions.js";

/** Stands for a content hash that is not known yet; it takes the same room. */
const ANY_CONTENT_HASH = "0".repeat(16);

/**
 * Refuse the running host compile when `pageIds` are more than even an empty
 * list can hold. Does nothing outside one. Earlier work on the list is not
 * counted: it can still be dropped, and a later compile can then succeed.
 *
 * @param pageIds - Pages that need vectors, repeats allowed.
 */
export function requireHostRoomForPages(pageIds: readonly PageId[]): void {
  const host = compilerModelScope();
  if (host?.kind !== "compile") return;
  // Those that take the least room first, so that as many as possible fit.
  const room = (pageId: PageId): number => Buffer.byteLength(JSON.stringify(pageId));
  const planned = [...new Set(pageIds)].sort((a, b) => room(a) - room(b))
    .map((pageId) => ({ pageId, attempts: 1, contentHash: ANY_CONTENT_HASH }));
  const maxPages = fitAdmissions([], planned).admitted.length;
  if (maxPages < planned.length) host.refuse(new CompilerOperationError("page_limit_exceeded", { pageLimit: { pages: planned.length, maxPages } }));
}
