/**
 * Report the IDs committed by a derived-page pass through the existing compile
 * write adapter. Keep the adapter as the single observable write/fault-injection
 * seam, and exclude floor-refused pages from downstream embedding reconciliation.
 *
 * ONE BODY. {@link applyCompilePageWritesWithIdsWith} is handed the compile page
 * write as an explicit DOMAIN collaborator (not storage); the root
 * {@link applyCompilePageWritesWithIdsLocked} keeps its signature and passes the
 * incumbent `applyCompilePageWritesLocked`, called at call time with exactly
 * the arguments it always got, so its module spies still see every call.
 */

import {
  applyCompilePageWritesLocked,
  type BeforeCompilePageWrites,
  type CompilePageWrite,
  type SkippedWrite,
} from "./compile-write.js";
import * as output from "../utils/output.js";
import { NOT_APPROVING, observePagesBefore, rebindPendingTargets, type ApprovingIds, type PageTextBefore } from "./candidate-target-rebind.js";
import { qualifiedPageId, type PageId } from "../utils/page-id.js";

/** The compile page write a derived pass goes through. Local: `applyCompilePageWritesLocked(root, items, options)`. */
export type CompilePageWritePass = (
  root: string,
  items: CompilePageWrite[],
  options: { beforeApply: BeforeCompilePageWrites } | undefined,
) => Promise<{ skipped: SkippedWrite[] }>;

/** Apply a derived pass, optionally persisting approved IDs before writes; return committed IDs. An approval names its own proposals in `approving`. */
export async function applyCompilePageWritesWithIdsLocked(
  root: string,
  items: CompilePageWrite[],
  beforeApply?: (pageIds: PageId[]) => Promise<void>,
  approving: ApprovingIds = NOT_APPROVING,
): Promise<PageId[]> {
  // Link resolution and repair are the tool's own edits: pending proposals pinned to the exact replaced text follow them.
  const before = await observePagesBefore(root, items);
  const committed = await applyCompilePageWritesWithIdsWith((at, writes, options) => applyCompilePageWritesLocked(at, writes, options), root, items, beforeApply);
  await rebindOrWarn(root, items.filter((item) => committed.includes(qualifiedPageId(item.namespace, item.slug))), before, approving);
  return committed;
}

/** THE ONE BODY of {@link applyCompilePageWritesWithIdsLocked}, over the page write it is handed. */
export async function applyCompilePageWritesWithIdsWith(
  writePages: CompilePageWritePass,
  root: string,
  items: CompilePageWrite[],
  beforeApply?: (pageIds: PageId[]) => Promise<void>,
): Promise<PageId[]> {
  const options = beforeApply ? {
    beforeApply: (allowed: CompilePageWrite[]) => beforeApply(allowed.map(item => qualifiedPageId(item.namespace, item.slug))),
  } : undefined;
  const { skipped } = await writePages(root, items, options);
  const blocked = new Set(skipped.map(({ item }) => item));
  return items.filter(item => !blocked.has(item)).map(item => qualifiedPageId(item.namespace, item.slug));
}

/**
 * Follow the tool's own link edits with the pending proposals' pins. A failure
 * here is safe (approval then refuses the unmoved pin and says how to recover), so
 * it must not stop a compile or approval whose pages are already written.
 */
async function rebindOrWarn(root: string, written: CompilePageWrite[], before: PageTextBefore, approving: ApprovingIds): Promise<void> {
  try {
    await rebindPendingTargets(root, written, before, approving);
  } catch (error) {
    output.status("!", output.warn(`Could not update pending proposals after link edits (${(error as Error).message}); a stale proposal will ask to be proposed again.`));
  }
}
