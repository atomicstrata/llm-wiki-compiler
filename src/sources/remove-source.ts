/**
 * @file src/sources/remove-source.ts
 * @description Remove a source and everything compiled from it, for a host
 * that must show its user the content is gone before the next compile runs.
 *
 * `llmwiki rm` keeps a page that other sources share, with the removed text in
 * it, until a compile rewrites it. Here that page goes too; its other sources
 * own it still, so the next compile writes it again from them alone. Nothing
 * here calls a model or an embedding provider.
 *
 * ORDER. Everything that can refuse is read first. The compile state then
 * claims for this source every page that goes, so nothing found only in a
 * page's own text is forgotten once that page is gone. Next go the proposals,
 * the vectors, the source with its originals, the pages, and the index. The
 * state drops the source LAST. A removal that stopped anywhere is finished by
 * calling it again, and a compile in between sees a deleted source. The
 * vectors go before the pages because such a compile may skip embeddings.
 */

import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { assertCandidateNamespacesHealthyFrom, diskCandidateCustodyReads } from "../compiler/candidate-custody.js";
import { deleteCandidateEntries } from "../compiler/candidates.js";
import { listCandidateFileEntries } from "../compiler/candidate-read.js";
import { generateIndex } from "../compiler/indexgen.js";
import { generateMOC } from "../compiler/obsidian.js";
import { indexedActive } from "../indexed/routing.js";
import { collectAllPages } from "../linter/rules-shared.js";
import { withCooperativeWriterLock } from "../operation-bundles/registered-project-lock.js";
import { loadNonDefaultProfile } from "../profile/block.js";
import { loadSchema } from "../schema/index.js";
import { recoverJournalBeforeCompile } from "../trust/journal-recovery.js";
import { readConfinedLeaf } from "../utils/confined-read.js";
import { CONCEPTS_DIR, INDEX_FILE, JOURNAL_PRESTATE_MAX_BYTES, SOURCES_DIR } from "../utils/constants.js";
import { openPageVectorRemoval, type RemovePageVectors } from "../utils/embeddings-remove.js";
import { safeReadFile } from "../utils/markdown.js";
import { applyFrozenSlugs, isRetiredAuthored, removeSourceFrom, writeState } from "../utils/state.js";
import type { WikiState } from "../utils/types.js";
import { deleteWikiPagesLocked } from "../wiki/delete-page.js";
import { countOriginals, hasKeptRecord } from "./originals.js";
import { listsMissingPage, pagesReached, pagesStillNaming, proposalsReached, proposalTargets, unaccountedPages, type PagesReached, type ProposalsReached, type ReachPage } from "./removal-reach.js";
import { localSourceRemovalSteps, readStateFailClosed } from "./removal.js";
import { listSelectedSourceFiles } from "./scan.js";
import { assertSafeSourceId } from "./source-record.js";
import { deleteSource, getSource, sourceFileMissing } from "./store.js";

/** What {@link removeSource} did. Pages are named by id, such as `concepts/alpha`. */
export interface RemoveSourceResult {
  /** The source's id, such as `note.md`. */
  id: string;
  /** False when the file was already gone and only what was compiled from it was left. */
  sourceDeleted: boolean;
  /** Pages that no other source supports. They do not come back. */
  pagesRemoved: string[];
  /** Pages that also come from something else. They are gone now, and the next compile writes them again without this source. */
  pagesToRebuild: string[];
  /** Ids of the pending proposals removed: those made only from this source or compiled for a page that is gone, except imported drafts. */
  proposalsRemoved: string[];
  /**
   * What was NOT removed although it names this source or a removed page: saved
   * answers, authored and typed pages, pages of other sources, and proposals
   * that other sources share. It may repeat what the source said; the caller decides.
   */
  stillNaming: { pages: string[]; proposals: string[] };
}

/** Everything a removal does, decided before its first change. */
interface RemovalWork {
  readonly id: string;
  readonly state: WikiState;
  readonly reached: PagesReached;
  readonly proposals: ProposalsReached;
  readonly stillNaming: string[];
  readonly removeVectors: RemovePageVectors;
}

/**
 * Remove the source `id` from the project at `root`, with its kept originals
 * and every page compiled from it. See the file comment for the order.
 *
 * @param root - Absolute project root.
 * @param id - The source's id, such as `note.md`.
 * @returns What was removed and what still names the source, or null when there is no such source and nothing compiled from it or kept for it is left. Null does not say that nothing names the source: such drafts and pages are listed only with a removal.
 * @throws Before any change: for an unsafe id, an indexed (`local-indexed`) project, or project records that cannot be read.
 */
export async function removeSource(root: string, id: string): Promise<RemoveSourceResult | null> {
  assertSafeSourceId(id);
  return withCooperativeWriterLock(root, "source removal", async () => {
    if (await indexedActive(root)) throw new Error("removeSource does not support a local-indexed project; use deleteSource and compile");
    const recovery = await recoverJournalBeforeCompile(root);
    if (recovery.status === "unsafe") throw new Error("an earlier write was interrupted and cannot be recovered safely; nothing was removed. Run `llmwiki doctor` to inspect it");
    const work = await planWork(root, id);
    return work === null ? null : carryOut(root, work);
  });
}

/** Whether `id` is the source's name exactly as stored: some disks also open it under another case or Unicode form, which no record uses. */
async function isStoredName(root: string, id: string): Promise<boolean> {
  const [folder, file] = await Promise.all([realpath(path.join(root, SOURCES_DIR)), realpath(path.join(root, SOURCES_DIR, id))]);
  return path.relative(folder, file).split(path.sep).join("/") === id;
}

/** Reject when `folder` or one below it cannot be listed: reading the pages takes such a folder for an empty one. A missing one has no pages. */
async function assertListable(folder: string): Promise<void> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  // Hidden folders, such as an editor's, hold no pages.
  for (const entry of entries) if (entry.isDirectory() && !entry.name.startsWith(".")) await assertListable(path.join(folder, entry.name));
}

/** Read what a later step would otherwise refuse on, after pages are gone. */
async function assertRecordsReadable(root: string, id: string): Promise<void> {
  await countOriginals(root, id);
  await assertListable(path.join(root, path.dirname(INDEX_FILE)));
  await loadNonDefaultProfile(root);
  await assertCandidateNamespacesHealthyFrom(diskCandidateCustodyReads(root));
}

/** Whether a source whose file is gone is still in the compile state, or has originals kept for it. */
async function leftBehind(root: string, id: string, { sources }: WikiState): Promise<boolean> {
  return (sources[id] !== undefined && !isRetiredAuthored(sources[id])) || hasKeptRecord(root, id);
}

/** Read everything and decide. Changes nothing, except that an index left behind is written again when there is nothing else to do. */
async function planWork(root: string, id: string): Promise<RemovalWork | null> {
  const state = await readStateFailClosed(localSourceRemovalSteps(root));
  const present = (await getSource(root, id)) !== null;
  // Something at that path that is not this source, such as a link or another spelling of it, is not removed.
  if (present ? !(await isStoredName(root, id)) : !(await sourceFileMissing(root, id))) return null;

  await assertRecordsReadable(root, id);
  const [pages, entries, schema, sources, removeVectors] = await Promise.all([
    readPages(root), listCandidateFileEntries(root, true, { strictIo: true }), loadSchema(root), listSelectedSourceFiles(root), openPageVectorRemoval(root),
  ]);
  const reached = pagesReached(id, { pages, candidates: entries.map(({ candidate }) => candidate), state, sources, seeds: schema.seedPages });
  const gone = new Set(allPages(reached));
  const proposals = proposalsReached(id, entries, proposalTargets(id, reached, pages));
  if (!present && gone.size === 0 && proposals.goes.length === 0 && !(await leftBehind(root, id, state))) {
    // A removal and then a compile may both have stopped just before the index.
    if (listsMissingPage(await safeReadFile(path.join(root, INDEX_FILE)), pages)) await writeIndexes(root);
    return null;
  }
  await assertRemovable(root, gone);
  const named = [...pagesStillNaming(id, pages, gone), ...unaccountedPages(pages, schema.seedPages, gone)];
  return { id, state, reached, proposals, removeVectors, stillNaming: [...new Set(named)] };
}

/** Refuse, as the journal would after the source is gone, a page it cannot keep a copy of: unreadable, or too large. */
async function assertRemovable(root: string, gone: ReadonlySet<string>): Promise<void> {
  const concepts = path.join(root, CONCEPTS_DIR);
  for (const slug of gone) {
    const read = await readConfinedLeaf(root, path.join(concepts, `${slug}.md`), concepts, JOURNAL_PRESTATE_MAX_BYTES);
    if (read.kind === "unavailable") throw new Error(`${CONCEPTS_DIR}/${slug}.md cannot be read or is too large to be removed safely; nothing was removed`);
  }
}

/** Write the index and the map of content from the pages there are. */
async function writeIndexes(root: string): Promise<void> {
  await generateIndex(root);
  await generateMOC(root);
}

/** Every concept slug that goes. */
const allPages = ({ removed, shared, seeds }: PagesReached): string[] => [...removed, ...shared, ...seeds];

/** Every page in a folder of `wiki/`, by id. The files beside those folders (index, MOC, log) are the compiler's own. */
async function readPages(root: string): Promise<ReachPage[]> {
  const pages = await collectAllPages(root, "wiki-wide");
  return pages.map(({ filePath, content }) => ({
    id: path.relative(path.join(root, "wiki"), path.resolve(root, filePath)).split(path.sep).join("/").replace(/\.md$/, ""),
    content,
  })).filter(({ id }) => id.includes("/"));
}

/** Record in the state, before any page goes, which sources account for it, so a retry and the next compile know. */
async function claimPages(root: string, { state, reached }: RemovalWork): Promise<void> {
  let changed = false;
  for (const [file, slugs] of reached.owners) {
    const entry = state.sources[file] ?? { hash: "", compiledAt: "", concepts: [] };
    const missing = slugs.filter((slug) => !entry.concepts.includes(slug));
    if (missing.length === 0) continue;
    state.sources[file] = { ...entry, concepts: [...entry.concepts, ...missing] };
    changed = true;
  }
  if (changed) await writeState(root, state);
}

/** Make the changes, in the order the file comment gives. */
async function carryOut(root: string, work: RemovalWork): Promise<RemoveSourceResult> {
  const { id, state, reached, proposals } = work;
  await claimPages(root, work);
  await deleteCandidateEntries(root, proposals.goes);
  await work.removeVectors(new Set(allPages(reached).map(pageId)));
  const sourceDeleted = await deleteSource(root, id);
  const { skipped } = await deleteWikiPagesLocked(root, allPages(reached));
  await writeIndexes(root);
  const waiting = new Set([...(state.frozenSlugs ?? []), ...reached.shared]);
  await writeState(root, applyFrozenSlugs(removeSourceFrom(state, id), waiting));

  const kept = new Set(skipped.map(({ slug }) => slug));
  const deleted = (slugs: string[]): string[] => slugs.filter((slug) => !kept.has(slug)).map(pageId);
  return {
    id, sourceDeleted, pagesRemoved: deleted(reached.removed), pagesToRebuild: deleted([...reached.shared, ...reached.seeds]), proposalsRemoved: proposals.goes.map(({ fileId }) => fileId),
    stillNaming: { pages: [...work.stillNaming, ...[...kept].map(pageId)], proposals: proposals.stays },
  };
}

/** The id of a concept page. */
const pageId = (slug: string): string => `concepts/${slug}`;
