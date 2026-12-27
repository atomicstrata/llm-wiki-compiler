/**
 * JSON-LD graph export format writer.
 *
 * Produces a JSON-LD document using schema.org vocabulary so the wiki graph
 * can be consumed by linked-data tooling, knowledge graph platforms, or any
 * agent that understands the Schema.org ontology.
 *
 * Each wiki page is represented as a schema:Article node. Links derived from
 * [[wikilinks]] are expressed as schema:mentions relationships between nodes.
 */

import { graphIdsFor, type GraphIds } from "./graph-ids.js";
import { qualifiedPageId } from "../utils/page-id.js";
import type { ExportPage, LinkPage } from "./types.js";

/** Base URL used for page IRIs when no external URL is configured. */
const LOCAL_BASE = "urn:llmwiki:";

/**
 * The node ids a page mentions. A link to a page that is not exported keeps its
 * own text, unless that text is the id of a page the link does not lead to.
 */
function mentionedIds(page: ExportPage, ids: GraphIds): string[] {
  const mentioned = page.links.map((link) => ids.resolve(link) ?? (ids.isNodeId(link) ? undefined : link));
  return [...new Set(mentioned.filter((id) => id !== undefined))];
}

/** Build the IRI for a page's node id. */
function pageIri(nodeId: string): string {
  return `${LOCAL_BASE}${nodeId}`;
}

/**
 * Serialise one ExportPage as a JSON-LD Article node.
 *
 * An undated page OMITS `dateCreated`/`dateModified` rather than emitting `""`:
 * schema.org types both as a Date, and the empty string is not a Date — it is a
 * value a linked-data consumer has to special-case, where an absent property is
 * simply an unstated one.
 */
function pageToJsonLd(page: ExportPage, ids: GraphIds): Record<string, unknown> {
  const node: Record<string, unknown> = {
    "@id": pageIri(ids.idOf(page)),
    "@type": "Article",
    name: page.title,
    description: page.summary,
    ...(page.createdAt ? { dateCreated: page.createdAt } : {}),
    ...(page.updatedAt ? { dateModified: page.updatedAt } : {}),
  };

  if (page.tags.length > 0) {
    node["keywords"] = page.tags;
  }

  // schema.org/isBasedOn is the standard property for citing source material.
  if (page.sources.length > 0) {
    node["isBasedOn"] = page.sources;
  }

  const mentioned = mentionedIds(page, ids);
  if (mentioned.length > 0) {
    node["mentions"] = mentioned.map((target) => ({ "@id": pageIri(target) }));
  }

  return node;
}

/**
 * Build the JSON-LD graph document from a list of export pages.
 * @param pages - Sorted array of export pages.
 * @param linkPages - Every page a link can name; see {@link graphIdsFor}.
 * @returns Pretty-printed JSON-LD string.
 */
export function buildJsonLd(pages: ExportPage[], linkPages: readonly LinkPage[] = pages): string {
  const ids = graphIdsFor(pages, linkPages, ({ pageDirectory, slug }, needsDirectory) =>
    needsDirectory ? qualifiedPageId(pageDirectory, slug) : slug,
  );
  const doc = {
    "@context": "https://schema.org",
    "@graph": pages.map((page) => pageToJsonLd(page, ids)),
  };
  return JSON.stringify(doc, null, 2);
}
