/**
 * GraphML export format writer.
 *
 * Produces a GraphML XML document representing the wiki link graph.
 * Each page becomes a node; each [[wikilink]] between pages becomes a
 * directed edge. Node attributes carry page metadata (title, summary, tags).
 *
 * GraphML is the standard XML format for graph exchange and is supported by
 * Gephi, yEd, NetworkX, and many other graph tools.
 */

import { graphIdsFor, type GraphIds } from "./graph-ids.js";
import type { ExportPage, LinkPage } from "./types.js";

/** XML special characters that must be escaped in attribute values and text. */
const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

/** Escape a string for safe inclusion in XML. */
function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => XML_ESCAPES[ch] ?? ch);
}

/** GraphML attribute key definitions. */
const KEY_DEFS = [
  '<key id="title"     for="node" attr.name="title"     attr.type="string"/>',
  '<key id="summary"   for="node" attr.name="summary"   attr.type="string"/>',
  '<key id="tags"      for="node" attr.name="tags"      attr.type="string"/>',
  '<key id="sources"   for="node" attr.name="sources"   attr.type="string"/>',
  '<key id="createdAt" for="node" attr.name="createdAt" attr.type="string"/>',
  '<key id="updatedAt" for="node" attr.name="updatedAt" attr.type="string"/>',
].join("\n  ");

/**
 * One `<data>` element, or nothing when the page declares no value.
 *
 * GraphML treats an absent `<data>` as "this node does not carry that
 * attribute", which is exactly what an undeclared timestamp means. An empty
 * element would instead assert the attribute IS the empty string — a value a
 * consumer parsing dates has to special-case.
 */
function optionalData(key: string, value: string | undefined): string[] {
  return value ? [`    <data key="${key}">${escapeXml(value)}</data>`] : [];
}

/**
 * Characters outside the XML NMTOKEN set GraphML requires of ids, plus `:`,
 * which {@link graphmlId} keeps for its own use.
 */
const ID_ESCAPED_CHARS =
  /[^-.\w\u00B7\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u037D\u037F-\u1FFF\u200C\u200D\u203F\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}]/gu;

/**
 * The GraphML node id of a page: its slug, with any character an NMTOKEN can't
 * hold written as `:<hex code>:`. A page that needs its directory gets it as a
 * prefix, as in `queries:retrieval`. No two pages share an id: escapes come with two colons each, so only
 * a prefixed id has an odd number of them.
 */
function graphmlId({ pageDirectory, slug }: ExportPage, needsDirectory: boolean): string {
  const escaped = slug.replace(ID_ESCAPED_CHARS, (char) => `:${char.codePointAt(0)!.toString(16)}:`);
  return needsDirectory ? `${pageDirectory}:${escaped}` : escaped;
}

/** Serialise one ExportPage as a GraphML <node> element. */
function pageToNode(page: ExportPage, ids: GraphIds): string {
  const tags = page.tags.join(", ");
  const sources = page.sources.join(", ");
  return [
    `  <node id="${escapeXml(ids.idOf(page))}">`,
    `    <data key="title">${escapeXml(page.title)}</data>`,
    `    <data key="summary">${escapeXml(page.summary)}</data>`,
    `    <data key="tags">${escapeXml(tags)}</data>`,
    `    <data key="sources">${escapeXml(sources)}</data>`,
    ...optionalData("createdAt", page.createdAt),
    ...optionalData("updatedAt", page.updatedAt),
    `  </node>`,
  ].join("\n");
}

/** Build all <edge> elements for a single source page's outgoing links. */
function pageToEdges(page: ExportPage, ids: GraphIds): string[] {
  const targets = new Set(page.links.map(ids.resolve).filter((id) => id !== undefined));
  return [...targets].map(
    (target) =>
      `  <edge source="${escapeXml(ids.idOf(page))}" target="${escapeXml(target)}"/>`,
  );
}

/**
 * Build the GraphML document from a list of export pages.
 * Only edges whose target resolves to a page in the set are included so the
 * graph contains no dangling references.
 * @param pages - Sorted array of export pages.
 * @param linkPages - Every page a link can name; see {@link graphIdsFor}.
 * @returns GraphML XML string.
 */
export function buildGraphml(pages: ExportPage[], linkPages: readonly LinkPage[] = pages): string {
  const ids = graphIdsFor(pages, linkPages, graphmlId);
  const nodes = pages.map((p) => pageToNode(p, ids)).join("\n");
  const edges = pages.flatMap((p) => pageToEdges(p, ids)).join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<graphml xmlns="http://graphml.graphdrawing.org/graphml"',
    '         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    '         xsi:schemaLocation="http://graphml.graphdrawing.org/graphml',
    '           http://graphml.graphdrawing.org/graphml/1.0/graphml.xsd">',
    `  ${KEY_DEFS}`,
    '  <graph id="wiki" edgedefault="directed">',
    nodes,
    edges,
    "  </graph>",
    "</graphml>",
    "",
  ].join("\n");
}
