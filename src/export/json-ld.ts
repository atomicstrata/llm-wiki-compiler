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
import type { ExportPage } from "./types.js";

/** Base URL used for page IRIs when no external URL is configured. */
const LOCAL_BASE = "urn:llmwiki:";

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

  if (page.links.length > 0) {
    const targets = new Set(page.links.map((link) => ids.resolve(link) ?? link));
    node["mentions"] = [...targets].map((target) => ({ "@id": pageIri(target) }));
  }

  return node;
}

/**
 * Build the JSON-LD graph document from a list of export pages.
 * @param pages - Sorted array of export pages.
 * @returns Pretty-printed JSON-LD string.
 */
export function buildJsonLd(pages: ExportPage[]): string {
  const ids = graphIdsFor(pages, ({ pageDirectory, slug }, isShadowed) =>
    isShadowed ? qualifiedPageId(pageDirectory, slug) : slug,
  );
  const doc = {
    "@context": "https://schema.org",
    "@graph": pages.map((page) => pageToJsonLd(page, ids)),
  };
  return JSON.stringify(doc, null, 2);
}
