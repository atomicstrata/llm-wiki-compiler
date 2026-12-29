/**
 * @file src/compiler/rebuild-sources.ts
 * @description The explicit SELECTED-SOURCE REBUILD request of a compile
 * (`llmwiki compile --rebuild-source <ids...>`, SDK `rebuildSources`).
 *
 * WHAT IT DOES. A named source that change detection finds `unchanged` is
 * PROMOTED to `changed`, exactly as a prompt-modifier change promotes every
 * unchanged source: it is extracted again (never from its committed
 * extraction snapshot, which only unchanged unrequested sources may reuse),
 * its shared-owner closure follows by the ordinary rules, and a pending
 * review candidate with the same bytes does not demote it. Everything else the
 * compile would do anyway (new, changed and deleted sources) is still done,
 * unchanged: the request only ADDS work. No state record is edited or removed.
 *
 * THE REQUEST. Source ids are source-relative POSIX paths, as compile state
 * and compile output name them (`notes/a.md`, never `sources/notes/a.md`). A
 * leading `./` is dropped; the list is deduplicated and sorted, so the same
 * selection always has one canonical form (the batch compile binds that form
 * to its run identity, only when a selection is supplied).
 *
 * REFUSALS, before any page, state or run effect and before the provider is
 * checked: a malformed or escaping id, more than {@link MAX_REBUILD_SOURCES}
 * ids, a non-Markdown id, an id the project's source selection excludes (or a
 * nested id when recursion is off), and an id that is not a confined regular
 * file on disk (absent, a link or under a linked directory, not a regular
 * file, or unreadable). The compile re-checks, after its own change detection
 * under the lock, that every selected source was detected as present.
 */

import path from "node:path";
import { isSourceSelected, loadSourceSelectionFrom } from "../sources/selection.js";
import { diskLocalReads } from "../storage/disk-local-reads.js";
import { openConfinedLeaf } from "../utils/confined-read.js";
import { SOURCES_DIR } from "../utils/constants.js";
import * as output from "../utils/output.js";
import type { SourceChange } from "../utils/types.js";

/** The most sources one rebuild request may name. */
export const MAX_REBUILD_SOURCES = 1_000;
/** How much of a refused id a message quotes. */
const QUOTED_ID_CHARS = 120;

/** A refused rebuild request (nothing was written, no provider was checked). */
export class RebuildSourceError extends Error {
  constructor(message: string) {
    super(`compile_rebuild_source_refused: ${message}`);
    this.name = "RebuildSourceError";
  }
}

/** One id, quoted for a message. */
const quoted = (id: string): string => JSON.stringify(id.slice(0, QUOTED_ID_CHARS));

/** One id in canonical form, or a refusal naming why it is malformed or escapes `sources/`. */
function canonicalId(raw: string): string {
  const id = raw.replace(/^(\.\/)+/, "");
  const malformed = !id || path.posix.isAbsolute(id) || path.win32.isAbsolute(id) || /[\\\0]/.test(id)
    || id.split("/").some((part) => !part || part === "." || part === "..");
  if (malformed) throw new RebuildSourceError(`${quoted(raw)} is not a source-relative path inside sources/ (name it as compile state does, e.g. notes/a.md)`);
  return id;
}

/** The canonical selection: valid ids, deduplicated and sorted; refuses an empty or oversized request. */
export function normalizeRebuildSources(ids: readonly string[]): string[] {
  if (ids.length === 0) throw new RebuildSourceError("--rebuild-source needs at least one source id");
  const canonical = [...new Set(ids.map(canonicalId))].sort();
  if (canonical.length > MAX_REBUILD_SOURCES) throw new RebuildSourceError(`at most ${MAX_REBUILD_SOURCES} sources can be rebuilt at once (got ${canonical.length}); split the request`);
  return canonical;
}

/** Refuse `id` unless it is a confined regular file at its place under `sources/` (opened no-follow, then closed unread). */
async function assertOnDisk(root: string, id: string): Promise<void> {
  const leaf = path.join(root, SOURCES_DIR, id);
  const opened = await openConfinedLeaf(root, leaf, path.dirname(leaf));
  if (opened.kind === "confirmed") return void (await opened.handle.close().catch(() => {}));
  if (opened.kind === "absent") throw new RebuildSourceError(`sources/${id.slice(0, QUOTED_ID_CHARS)} does not exist (an unknown id, or a deleted source: a plain compile retires a deleted source)`);
  throw new RebuildSourceError(`sources/${id.slice(0, QUOTED_ID_CHARS)} is a link, sits under a linked directory, is not a regular file or cannot be read; only regular source files can be rebuilt`);
}

/**
 * Refuse the canonical `ids` unless each is a selected Markdown source that is
 * a confined regular file of the project at `root`. Reads only: the project
 * configuration and one no-follow open per id.
 */
async function assertRebuildSourcesPresent(root: string, ids: readonly string[]): Promise<void> {
  const selection = await loadSourceSelectionFrom(diskLocalReads(root));
  for (const id of ids) {
    if (!id.endsWith(".md")) throw new RebuildSourceError(`${quoted(id)} is not a Markdown source (.md); only compiled sources can be rebuilt`);
    if (!isSourceSelected(id, selection)) throw new RebuildSourceError(`${quoted(id)} is excluded by the project's source selection (sources.exclude, or a nested path while sources.recursive is off)`);
    await assertOnDisk(root, id);
  }
}

/** The canonical selection of `ids` after the pre-effect checks, or `undefined` when none was requested. */
export async function checkedRebuildSources(root: string, ids: readonly string[] | undefined): Promise<string[] | undefined> {
  if (ids === undefined) return undefined;
  const canonical = normalizeRebuildSources(ids);
  await assertRebuildSourcesPresent(root, canonical);
  return canonical;
}

/**
 * Promote every selected source detection found `unchanged` to `changed`
 * (logging each), after refusing a selected source this detection did not find
 * present (it vanished, or became unselected, since the pre-effect check).
 */
export function forceRebuild(changes: SourceChange[], selected: ReadonlySet<string>): SourceChange[] {
  const present = new Set(changes.filter((change) => change.status !== "deleted").map((change) => change.file));
  for (const file of selected) {
    if (!present.has(file)) throw new RebuildSourceError(`sources/${file.slice(0, QUOTED_ID_CHARS)} was not found by change detection (it disappeared or is no longer selected); nothing was written`);
  }
  return changes.map((change) => {
    if (change.status !== "unchanged" || !selected.has(change.file)) return change;
    output.status("~", output.info(`${change.file} [rebuild requested]`));
    return { ...change, status: "changed" as const };
  });
}
