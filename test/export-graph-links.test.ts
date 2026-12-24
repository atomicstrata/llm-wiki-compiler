/**
 * Graph exports (GraphML and JSON-LD) name each page once and connect the pages
 * its wikilinks reach in the viewer: exact `concepts/` and `queries/` targets,
 * bare slugs with concepts first, and declared aliases.
 */

import { describe, expect, it } from "bun:test";
import { buildGraphml } from "../src/export/graphml.js";
import { buildJsonLd } from "../src/export/json-ld.js";
import { collectExportPages } from "../src/export/collect.js";
import type { ExportPage } from "../src/export/types.js";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { writePage } from "./fixtures/write-page.js";
import path from "node:path";

const COLLIDING_SLUG = "retrieval";

/** A project whose concept and saved query share a slug, both linked by a third page with `body`. */
async function exportPagesFor(body: string): Promise<ExportPage[]> {
  const root = await makeTempRoot("export-graph-links");
  const concepts = path.join(root, "wiki/concepts");
  await writePage(concepts, COLLIDING_SLUG, { title: "Retrieval", aliases: ["Lookup Step"] }, "Concept body.");
  await writePage(path.join(root, "wiki/queries"), COLLIDING_SLUG, { title: "Retrieval?" }, "Answer body.");
  await writePage(concepts, "overview", { title: "Overview" }, body);
  return collectExportPages(root);
}

/** Every GraphML node id and the targets of the overview page's edges. */
function readGraphml(pages: ExportPage[]): { nodes: string[]; targets: string[] } {
  const xml = buildGraphml(pages);
  const captures = (pattern: RegExp): string[] => Array.from(xml.matchAll(pattern), (match) => match[1]).sort();
  return { nodes: captures(/<node id="([^"]+)"/g), targets: captures(/<edge source="overview" target="([^"]+)"/g) };
}

/** Every JSON-LD node id and the ids the overview page mentions, without the shared URN prefix. */
function readJsonLd(pages: ExportPage[]): { nodes: string[]; targets: string[] } {
  const graph = JSON.parse(buildJsonLd(pages))["@graph"] as { "@id": string; mentions?: { "@id": string }[] }[];
  const bare = (node: { "@id": string }): string => node["@id"].replace("urn:llmwiki:", "");
  const overview = graph.find((node) => bare(node) === "overview");
  return { nodes: graph.map(bare).sort(), targets: (overview?.mentions ?? []).map(bare).sort() };
}

const FORMATS = [["GraphML", readGraphml], ["JSON-LD", readJsonLd]] as const;

describe.each(FORMATS)("%s graph links", (_format, read) => {
  it.each([
    ["a qualified concept", "[[concepts/retrieval]]", ["retrieval"]],
    ["a qualified query", "[[queries/retrieval]]", ["queries/retrieval"]],
    ["a bare slug shared by both", "[[Retrieval]]", ["retrieval"]],
    ["a declared alias", "[[Lookup Step]]", ["retrieval"]],
    ["one page under two spellings", "[[Retrieval]] and [[concepts/retrieval]]", ["retrieval"]],
  ])("connects %s", async (_case, body, targets) => {
    expect(read(await exportPagesFor(body))).toEqual({ nodes: ["overview", "queries/retrieval", "retrieval"], targets });
  });
});
