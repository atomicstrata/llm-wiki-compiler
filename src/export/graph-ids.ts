/**
 * Page identities and link resolution shared by the graph exports (GraphML and
 * JSON-LD).
 *
 * Each format spells its own node ids, because what is legal in an IRI is not
 * always legal in XML. What they share is which page needs a distinct id, a
 * saved query whose slug a concept also uses, and where a link leads. Links
 * resolve through the viewer's {@link resolveBareSlug}, so an export connects
 * the pages the viewer does: exact `concepts/` and `queries/` targets, bare
 * slugs with concepts first, then declared aliases.
 */

import { resolveBareSlug } from "../viewer/collect.js";
import type { ExportPage } from "./types.js";

/** Id lookups over one list of export pages. */
export interface GraphIds {
  /** The node id of an exported page. */
  idOf(page: ExportPage): string;
  /** The node id of the exported page a link names, or undefined when there is none. */
  resolve(link: string): string | undefined;
}

/**
 * Assign node ids to `pages` and index them for link resolution.
 *
 * @param pages - The exported pages.
 * @param nodeId - The format's id for a page. `isShadowed` is true for a saved
 *   query whose slug a concept also uses, which must not get the concept's id.
 */
export function graphIdsFor(
  pages: ExportPage[],
  nodeId: (page: ExportPage, isShadowed: boolean) => string,
): GraphIds {
  const conceptSlugs = new Set(pages.filter((page) => page.pageDirectory === "concepts").map((page) => page.slug));
  const idOf = (page: ExportPage): string =>
    nodeId(page, page.pageDirectory === "queries" && conceptSlugs.has(page.slug));
  const entries = pages.map((page) => ({ ...page, id: `${page.pageDirectory}/${page.slug}` as const }));
  const nodeIds = new Map<string, string>(entries.map((page) => [page.id, idOf(page)]));
  return { idOf, resolve: (link) => nodeIds.get(resolveBareSlug(link, entries) ?? "") };
}
