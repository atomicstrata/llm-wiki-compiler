/**
 * @file src/context/typed-pages.ts
 * @description The context pool's OWN policy over a non-default profile's typed
 * entity pages: `retrieval.includeInContext`.
 *
 * The viewer snapshot already carries every profile-VALID typed entity page in
 * `snapshot.pages` — that is what makes them lexically rankable (by prompt match,
 * no embeddings needed), selectable as primaries with their body, and reachable
 * through the snapshot graph's relation edges. This module used to splice them in
 * itself, from a second `collectEntityPages` read; doing that on top of a snapshot
 * that already has them would list every typed page twice, so the job here is now
 * the one thing the SNAPSHOT must not do — apply a retrieval policy.
 *
 * That separation is the point. A page an entity type keeps out of CONTEXT is
 * still a page a user can open in the viewer, so the exclusion belongs to the
 * context pool, not to the shared page list.
 *
 * The same exclusion scopes the context GRAPH: an excluded page's node and every
 * edge incident to it are removed from a context-only copy of the graph, so
 * expansion can neither emit the page as a neighbor nor traverse through it to a
 * second hop. Removal is by the excluded pages' own IDs, never by "absent from
 * the pool", so a genuine dangling target keeps its ghost node and gap
 * diagnostic, and an excluded real page never turns into a fake dangling one.
 * The viewer's shared graph object is never mutated.
 *
 * `includeInContext` is tri-state: an explicit `false` drops that type's pages
 * from the pool; omitted or `true` keeps them. A DEFAULT project has no typed
 * pages at all, so the pool is the snapshot's own list and the default context
 * pack is byte-identical. Profile-INVALID pages were already excluded upstream by
 * the SHARED `invalidEntityPagePaths`, so an unvalidated page is never promoted
 * as clean primary evidence.
 */

import type { PreloadedProfile } from "../profile/block.js";
import type { ProfilePack } from "../profile/types.js";
import type { GraphData, GraphNodeId, ViewerPage, ViewerSnapshot } from "../viewer/types.js";

/**
 * Return a snapshot whose `pages` pool honours each entity type's
 * `retrieval.includeInContext`.
 *
 * The ORIGINAL snapshot object is returned unchanged whenever nothing is
 * excluded (the built-in default profile or a profile that opts nothing out), so
 * the common path allocates nothing and the default context pack is
 * byte-identical. Pure: the caller loaded the profile ONCE (its load failure is
 * the caller's), so one pack is never assembled against two mid-swapped profiles.
 *
 * @param snapshot - The frozen viewer snapshot to scope.
 * @param preloaded - The caller's non-default profile, or `null` for the built-in default.
 * @returns The snapshot, minus any typed page its entity type keeps out of
 *   context, with those pages' graph nodes and incident edges removed too.
 */
export function narrowSnapshotToContextPool(snapshot: ViewerSnapshot, preloaded: PreloadedProfile): ViewerSnapshot {
  if (preloaded === null) return snapshot; // default profile → byte-identical pool
  const profile = preloaded.profile;
  const excludedIds = new Set<GraphNodeId>();
  for (const page of snapshot.pages) {
    if (isExcludedFromContext(page, profile)) excludedIds.add(page.id);
  }
  if (excludedIds.size === 0) return snapshot;
  return {
    ...snapshot,
    pages: snapshot.pages.filter((page) => !excludedIds.has(page.id)),
    graph: withoutNodes(snapshot.graph, excludedIds),
  };
}

/**
 * A new graph without the `excludedIds` nodes and every edge touching one. The
 * input graph is left untouched because the viewer shares it. Only the listed
 * IDs are removed: ghost nodes and their edges survive, so dangling-link and
 * dangling-relation gaps are reported exactly as before.
 */
function withoutNodes(graph: GraphData, excludedIds: ReadonlySet<GraphNodeId>): GraphData {
  return {
    nodes: graph.nodes.filter((node) => !excludedIds.has(node.id)),
    edges: graph.edges.filter((edge) => !excludedIds.has(edge.source) && !excludedIds.has(edge.target)),
  };
}

/**
 * True when `page` is a typed entity page whose type declares
 * `retrieval.includeInContext: false`. Default pages are never excluded — the
 * flag lives on an entity type definition, and they have none.
 */
function isExcludedFromContext(page: ViewerPage, profile: ProfilePack): boolean {
  if (page.entityType === undefined) return false;
  return profile.entities[page.entityType]?.retrieval?.includeInContext === false;
}
