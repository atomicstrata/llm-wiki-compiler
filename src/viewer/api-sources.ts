/** Raw-source metadata, content and original-file routes, separate from typed source entities. */
import type { ServerResponse } from "http";
import type { ViewerSnapshot } from "./types.js";
import { readViewerSource } from "./source-access.js";
import { writeAccessContent, writeAccessMetadata } from "./api-access-response.js";
import { writeJsonError } from "./respond.js";
import { PathSafetyError } from "./path-safety.js";
import { describeOriginal, writeOriginal } from "./original-access.js";

/** What may follow the source identifier. */
const SUBRESOURCES: ReadonlySet<string | undefined> = new Set([undefined, "content", "original"]);

/** Decode one route segment once; nested IDs encode slashes, and traversal is rejected. */
export async function handleApiSource(res: ServerResponse, snapshot: Pick<ViewerSnapshot, "root" | "sourceFilenames">, pathname: string, isLoopback: boolean): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const parts = pathname.slice("/api/source/".length).split("/");
  if (parts.length > 2 || !SUBRESOURCES.has(parts[1])) {
    writeJsonError(res, 400, "invalid_source_id", "Invalid source identifier.");
    return;
  }
  try {
    const id = decodeURIComponent(parts[0]);
    const result = await readViewerSource(snapshot.root, snapshot.sourceFilenames, id, isLoopback);
    if (parts[1] === "content") writeAccessContent(res, result, id, false);
    else if (parts[1] === "original") await writeOriginal(res, snapshot.root, id, result);
    else {
      const original = await describeOriginal(snapshot.root, id, result.body);
      writeAccessMetadata(res, original ? { ...result, original } : result);
    }
  } catch (error) {
    if (!(error instanceof PathSafetyError) && !(error instanceof URIError)) throw error;
    writeJsonError(res, 400, "invalid_source_id", "Invalid source identifier.");
  }
}
