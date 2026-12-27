/** Raw-source metadata, content and original-file routes, separate from typed source entities. */
import { createHash } from "node:crypto";
import type { ServerResponse } from "http";
import type { ViewerSnapshot } from "./types.js";
import { readViewerSource } from "./source-access.js";
import { writeAccessContent, writeAccessMetadata } from "./api-access-response.js";
import { writeJsonError } from "./respond.js";
import { PathSafetyError } from "./path-safety.js";
import { describeOriginal, writeOriginal } from "./original-access.js";

/** Names the version of the source the text came from, so a page can tell that its requests agree. */
const REVISION_HEADER = "X-Source-Revision";

/** What may follow the source identifier. */
const SUBRESOURCES: ReadonlySet<string | undefined> = new Set([undefined, "content", "original"]);

/** Identify the version of a readable source by its exact text. */
function revisionOf(sourceText: unknown): string | undefined {
  return typeof sourceText === "string" ? createHash("sha256").update(sourceText).digest("hex") : undefined;
}

/** Decode one route segment once; nested IDs encode slashes, and traversal is rejected. */
export async function handleApiSource(res: ServerResponse, snapshot: Pick<ViewerSnapshot, "root" | "sourceFilenames">, url: URL, isLoopback: boolean): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const parts = url.pathname.slice("/api/source/".length).split("/");
  if (parts.length > 2 || !SUBRESOURCES.has(parts[1])) {
    writeJsonError(res, 400, "invalid_source_id", "Invalid source identifier.");
    return;
  }
  try {
    const id = decodeURIComponent(parts[0]);
    const result = await readViewerSource(snapshot.root, snapshot.sourceFilenames, id, isLoopback);
    const revision = revisionOf(result.body);
    if (parts[1] === "original") return await writeOriginal(res, snapshot.root, id, result, revision !== undefined && url.searchParams.get("revision") === revision);
    if (revision !== undefined) res.setHeader(REVISION_HEADER, revision);
    if (parts[1] === "content") return writeAccessContent(res, result, id, false);
    const original = await describeOriginal(snapshot.root, id, result.body);
    writeAccessMetadata(res, original ? { ...result, original } : result);
  } catch (error) {
    if (!(error instanceof PathSafetyError) && !(error instanceof URIError)) throw error;
    writeJsonError(res, 400, "invalid_source_id", "Invalid source identifier.");
  }
}
