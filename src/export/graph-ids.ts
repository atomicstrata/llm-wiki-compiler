/**
 * Node identities shared by the graph exports (GraphML and JSON-LD).
 *
 * A page's node keeps its bare slug as its id. Only a saved query whose slug a
 * concept also uses takes its qualified `queries/<slug>` id, because two nodes
 * under one id merge or invalidate the graph. Links resolve through the
 * viewer's {@link resolveBareSlug}, so an export connects the pages the viewer
 * does: exact `concepts/` and `queries/` targets, bare slugs with concepts
 * first, then declared aliases.
 */

import { resolveBareSlug } from "../viewer/collect.js";
import { qualifiedPageId } from "../utils/page-id.js";
import type { ExportPage } from "./types.js";

/** Id lookups over one list of export pages. */
export interface GraphIds {
  /** The node id of an exported page. */
  idOf(page: ExportPage): string;
  /** The node id of the exported page a link names, or undefined when there is none. */
  resolve(link: string): string | undefined;
}

/** Assign node ids to `pages` and index them for link resolution. */
export function graphIdsFor(pages: ExportPage[]): GraphIds {
  const conceptSlugs = new Set(pages.filter((page) => page.pageDirectory === "concepts").map((page) => page.slug));
  const idOf = ({ pageDirectory, slug }: ExportPage): string =>
    pageDirectory === "queries" && conceptSlugs.has(slug) ? qualifiedPageId(pageDirectory, slug) : slug;
  const entries = pages.map((page) => ({ ...page, id: `${page.pageDirectory}/${page.slug}` as const }));
  const nodeIds = new Map<string, string>(entries.map((page) => [page.id, idOf(page)]));
  return { idOf, resolve: (link) => nodeIds.get(resolveBareSlug(link, entries) ?? "") };
}
