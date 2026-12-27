/**
 * Decides, at the one place a proposal replaces another, whether the replaced record
 * stood for an edit nobody has resolved. No page is read: the records say it. A replaced
 * record (canonical or duplicate) means an unresolved edit when it already carries the
 * marker, or when the target it recorded differs from the target the replacement
 * records, since the page changed in between. A replaced record that recorded no target
 * (an earlier release) and carries no marker means nothing, and a replacement that
 * records no target carries an existing marker only.
 *
 * The replacement's target being exactly the replaced record's own body is the retry of
 * an interrupted approval, not an edit.
 */
import { sha256Text } from "../connectors/hash.js";
import type { ReviewCandidate } from "../utils/types.js";

type Recorded = Pick<ReviewCandidate, "expectedTargetHash" | "expectTargetAbsent">;

/** The page a proposal recorded: its hash, "absent", or undefined when it recorded none. */
function recordedTarget(candidate: Recorded): string | undefined {
  if (candidate.expectTargetAbsent) return "absent";
  return candidate.expectedTargetHash;
}

/** Whether replacing `replaced` with a proposal recording `draft` leaves an edit unresolved. */
export function replacementLeavesUnresolvedEdit(
  replaced: readonly ReviewCandidate[],
  draft: Recorded & { unresolvedEdit?: true },
): boolean {
  if (draft.unresolvedEdit === true) return true;
  const next = recordedTarget(draft);
  return replaced.some((record) => {
    if (record.unresolvedEdit === true) return true;
    const previous = recordedTarget(record);
    if (next === undefined || previous === undefined || next === previous) return false;
    return next !== sha256Text(record.body);
  });
}
