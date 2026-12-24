/**
 * @file src/context/partial-pack.ts
 * @description The honesty signals a context pack carries when its pages came
 * from the partial-match fallback (see `./partial-match.ts`): a top-level
 * `partial-match` warning, and a suggested action that points at
 * `--include-sources` (CLI) / `includeSources` (MCP) when the selected pages
 * cite line ranges but no source text was included.
 *
 * Both are emitted ONLY for a partial pack, so every pack found by strict,
 * exact or semantic signals stays byte-identical.
 */

import type { RecommendedAction } from "../project/recommendations.js";
import type { ContextPrimary, ContextWarning } from "./types.js";

/** Warning for a pack whose pages came from a looser match on the prompt's content terms. */
export const PARTIAL_MATCH_WARNING: ContextWarning = {
  code: "partial-match",
  message:
    "Strict search found no page for this prompt, so these pages come from a looser match on the " +
    "prompt's content terms. Treat them as leads, not as confirmed evidence for an exact answer.",
};

/** Suggested action: re-run with source windows so cited line ranges come with their text. */
export const INCLUDE_SOURCES_ACTION: RecommendedAction = {
  command: 'llmwiki context --include-sources "<prompt>"',
  reason:
    "These pages cite line ranges of source files but no source text is included. " +
    "Re-run with --include-sources (MCP: includeSources: true) to add the cited text, " +
    "if you trust this agent with raw source text.",
  executable: { binary: "llmwiki", args: ["context", "--include-sources"], placeholders: ["prompt"] },
};

/** True when any selected page cites a line range, so a source window could exist. */
export function hasLineRangeCitations(primary: ContextPrimary[]): boolean {
  return primary.some((page) => page.citations.some((citation) => citation.start !== undefined));
}
