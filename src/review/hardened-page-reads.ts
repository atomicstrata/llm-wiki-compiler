/**
 * Page reads for the review target checks, over the existing root-anchored,
 * handle-bound confined leaf reader (the one the page apply uses for its pre-state):
 * the leaf is opened without following a link and without blocking, so a planted
 * FIFO cannot hang the lock holder, and it must be a regular file inside the
 * project. Only ENOENT is absence; a link, a FIFO, a directory, an oversize file or
 * any fault rejects with a non-ENOENT code, so callers treat it as "cannot verify".
 *
 * This narrows, but does not close, the window between this read and a later write:
 * the project lock stops other llmwiki processes, not an editor.
 */
import path from "node:path";
import { readConfinedLeafText } from "../storage/disk-guarded-leaves.js";
import { JOURNAL_PRESTATE_MAX_BYTES } from "../utils/constants.js";
import type { LegacyLocalReads } from "../storage/legacy-local-reads.js";

/** The text of the project-relative page, ENOENT when verifiably absent, EUNAVAILABLE for anything else. */
export function hardenedPageReads(root: string): Pick<LegacyLocalReads, "readText"> {
  const projectRoot = path.resolve(root);
  return {
    readText: async (relPath) => {
      const leaf = path.join(projectRoot, relPath);
      const read = await readConfinedLeafText(projectRoot, leaf, path.dirname(leaf), JOURNAL_PRESTATE_MAX_BYTES);
      if (read.kind === "ok") return read.body;
      const code = read.kind === "absent" ? "ENOENT" : "EUNAVAILABLE";
      throw Object.assign(new Error(`${relPath}: ${read.kind}`), { code });
    },
  };
}
