/**
 * Keeps a pending proposal's recorded target hash exact across the tool's own
 * link edits. A proposal pins the exact live page it was generated against; when
 * link resolution or repair then rewrites that page under the project lock, the
 * pin moves forward only if it equals the hash of the exact text the tool replaced,
 * to the hash of the text it wrote. A person's edit made before the tool's write
 * leaves the pin on a different hash, so it stays stale; an edit made after the
 * tool's write differs from the new pin, so it still refuses.
 *
 * CRASH SAFETY. The page write is journalled first; the pin moves afterwards. A
 * crash between them leaves the old pin against the new page, so approval refuses
 * (recoverable: reject the proposal and propose again). It can never permit an
 * overwrite, because a pin only ever names text a person has not edited.
 *
 * APPROVING PROPOSALS ARE EXCLUDED. An approval captures the exact record it will
 * delete before it writes the page. Moving that record's own pin would replace the
 * record, so the approval's cleanup would refuse it and leave it pending.
 */
import { selectReadableCandidateEntriesForMutation } from "./candidate-selection.js";
import { diskCandidateCustodyReads, observeCandidateCustodyFrom, CandidateCustodyUnavailableError } from "./candidate-custody.js";
import { serializeCandidate } from "./candidates.js";
import { hardenedPageReads } from "../review/hardened-page-reads.js";
import { sha256Text } from "../connectors/hash.js";
import type { ReviewCandidate } from "../utils/types.js";
import type { CompilePageWrite } from "./compile-write.js";

/** One page's text as the tool found it, or null when it did not exist. */
export type PageTextBefore = Map<string, string | null>;

/** IDs of the proposals an approval is applying; none outside an approval. */
export type ApprovingIds = ReadonlySet<string>;

export const NOT_APPROVING: ApprovingIds = new Set<string>();

function pageRel(item: CompilePageWrite): string {
  return `wiki/${item.namespace}/${item.slug}.md`;
}

/** The page's text, or null when it is absent or cannot be read safely; a null pin is never moved. */
async function readOrNull(root: string, rel: string): Promise<string | null> {
  return hardenedPageReads(root).readText(rel).catch(() => null);
}

/** Capture the exact text each page holds before the tool rewrites it. */
export async function observePagesBefore(root: string, items: readonly CompilePageWrite[]): Promise<PageTextBefore> {
  const before: PageTextBefore = new Map();
  for (const item of items) before.set(pageRel(item), await readOrNull(root, pageRel(item)));
  return before;
}

/** Move each matching pin from the replaced text's hash to the committed text's hash, in one store scan. `items` must be only the writes that committed. Records in `approving` are left exactly as they are. */
export async function rebindPendingTargets(
  root: string,
  items: readonly CompilePageWrite[],
  before: PageTextBefore,
  approving: ApprovingIds = NOT_APPROVING,
): Promise<void> {
  const moves = new Map<string, string>();
  for (const item of items) {
    const replaced = before.get(pageRel(item));
    // The pin follows the bytes the tool committed, never a read-back a person's save could have raced.
    if (replaced == null || replaced === item.body) continue;
    moves.set(`${item.namespace}/${item.slug}@${sha256Text(replaced)}`, sha256Text(item.body));
  }
  if (moves.size === 0) return;
  const reads = diskCandidateCustodyReads(root);
  const entries = await selectReadableCandidateEntriesForMutation(root, (candidate) => !approving.has(candidate.id) && moves.has(moveKey(candidate)));
  for (const entry of entries) {
    if (await observeCandidateCustodyFrom(reads, entry.custodyReceipt, "public") !== "restored") throw new CandidateCustodyUnavailableError();
    const moved = { ...entry.candidate, expectedTargetHash: moves.get(moveKey(entry.candidate)) };
    await reads.replaceLeaf(await reads.leafPath(entry.fileId, "pending"), serializeCandidate(moved));
  }
}

/** The target and the exact text hash a candidate is pinned to. */
function moveKey(candidate: ReviewCandidate): string {
  return `${candidate.targetEntityType ?? candidate.targetDirectory ?? "concepts"}/${candidate.slug}@${candidate.expectedTargetHash}`;
}
