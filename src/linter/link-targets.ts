/**
 * Shared retained target keys for broken-link findings and repair previews.
 * Bare-name behavior remains unchanged; explicit default-page references
 * require their own namespace and exact filename stem, matching the viewer.
 */
import path from "node:path";
import { CONCEPTS_DIR, QUERIES_DIR } from "../utils/constants.js";
import type { LintPageSources } from "./rules-shared.js";

/** Index bare legacy names and qualified identities without conflating them. */
export function retainedLinkTargets(
  pages: readonly { filePath: string }[], sources: Pick<LintPageSources, "locate">,
): Set<string> {
  const targets = new Set<string>();
  const defaultDirectories = new Map([CONCEPTS_DIR, QUERIES_DIR]
    .map((directory) => [sources.locate(directory), path.basename(directory)]));
  for (const page of pages) {
    const stem = path.basename(page.filePath, ".md");
    const directory = defaultDirectories.get(path.dirname(page.filePath));
    targets.add(stem.toLowerCase());
    if (directory) targets.add(`${directory}/${stem}`);
  }
  return targets;
}
