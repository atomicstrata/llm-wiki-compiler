/**
 * Page identities and link resolution shared by the graph exports (GraphML and
 * JSON-LD).
 *
 * Each format spells its own node ids, because what is legal in an IRI is not
 * always legal in XML. What they share is which page needs its directory in its
 * id, and where a link leads. Links
 * resolve through the viewer's {@link resolveBareSlug}, so an export connects
 * the pages the viewer does: exact `concepts/` and `queries/` targets, bare
 * slugs with concepts first, then declared aliases.
 */

import { resolveBareSlug } from "../viewer/collect.js";
import type { ExportPage, LinkPage } from "./types.js";

/** Id lookups over one list of export pages. */
export interface GraphIds {
  /** The node id of an exported page. */
  idOf(page: ExportPage): string;
  /** The node id of the exported page a link names, or undefined when there is none. */
  resolve(link: string): string | undefined;
  /** Whether an exported page has this node id. */
  isNodeId(id: string): boolean;
}

/**
 * Assign node ids to `pages` and index them for link resolution.
 *
 * @param pages - The exported pages.
 * @param linkPages - Every page a link can name, in the viewer's order. A link
 *   to a page that is not exported has no node, even if another page's alias
 *   or a saved query has the same name.
 * @param nodeId - The format's id for a page. `needsDirectory` is true for a
 *   page its slug alone does not identify: a saved query whose slug a concept
 *   also uses, or a page whose file name is only `.md`.
 */
export function graphIdsFor(
  pages: ExportPage[],
  linkPages: readonly LinkPage[],
  nodeId: (page: ExportPage, needsDirectory: boolean) => string,
): GraphIds {
  const conceptSlugs = new Set(linkPages.filter((page) => page.pageDirectory === "concepts").map((page) => page.slug));
  const idOf = (page: ExportPage): string =>
    nodeId(page, page.slug === "" || (page.pageDirectory === "queries" && conceptSlugs.has(page.slug)));
  const entries = linkPages.map((page) => ({ ...page, id: pageIdOf(page) }));
  const nodeIds = new Map<string, string>(pages.map((page) => [pageIdOf(page), idOf(page)]));
  const used = new Set(nodeIds.values());
  return {
    idOf,
    resolve: (link) => nodeIds.get(resolveBareSlug(link, entries) ?? ""),
    isNodeId: (id) => used.has(id),
  };
}

/** The id the viewer gives a page. */
function pageIdOf({ pageDirectory, slug }: LinkPage): `${LinkPage["pageDirectory"]}/${string}` {
  return `${pageDirectory}/${slug}`;
}
