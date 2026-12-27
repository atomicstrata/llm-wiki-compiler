/**
 * @file src/viewer/original-access.ts
 * @description The file a source was converted from, when `ingest --keep-original`
 * kept it. Only a loopback viewer offers it, like the source text itself. The
 * saved source names the copy by its digest, and every request checks the bytes
 * against that name, so an edited copy is refused instead of shown as the original.
 * A link also carries the version of the source it was made for: after the source
 * is ingested again, an old link is refused instead of opening the newer file.
 *
 * A PDF opens in the browser so a link can lead to a page. Anything else is only
 * ever downloaded: an HTML or SVG original must not run as part of the viewer.
 */
import type { ServerResponse } from "http";
import path from "node:path";
import { hasOriginal, originalNameIn, readOriginal } from "../sources/originals.js";
import { writeJsonError } from "./respond.js";
import { contentDispositionFor, PDF_RESPONSE_CSP } from "./workflow-pdf.js";

const PDF_EXTENSION = ".pdf";
const PDF_SIGNATURE = "%PDF-";

/** What the source page needs to offer the original. */
export interface OriginalInfo {
  readonly isPdf: boolean;
  /** False when the source names a copy that is no longer there. */
  readonly present: boolean;
}

/** Describe the original of a source from its readable text; undefined when it names none. */
export async function describeOriginal(root: string, id: string, sourceText: unknown): Promise<OriginalInfo | undefined> {
  const name = originalNameIn(sourceText);
  if (name === undefined) return undefined;
  return { isPdf: name.endsWith(PDF_EXTENSION), present: await hasOriginal(root, id, name) };
}

/** Send the original of a source that {@link readViewerSource} has already admitted, when the request is for its current version. */
export async function writeOriginal(res: ServerResponse, root: string, id: string, source: Record<string, unknown>, isCurrent: boolean): Promise<void> {
  if (source.contentAccess !== "available") return writeJsonError(res, 403, "loopback_required", "Content is available only on a loopback binding.");
  const name = originalNameIn(source.body);
  if (name === undefined) return writeJsonError(res, 404, "no_original", "No original file was kept for this source.");
  if (!isCurrent) return writeJsonError(res, 409, "source_changed", "The source has changed since this link was made. Reload the source page and open the original from there.");
  const bytes = await readOriginal(root, id, name);
  if (bytes === null) return writeJsonError(res, 409, "content_unavailable", "The original file is missing or has changed since it was kept.");
  const isPdf = name.endsWith(PDF_EXTENSION) && bytes.subarray(0, PDF_SIGNATURE.length).toString("latin1") === PDF_SIGNATURE;
  const disposition = contentDispositionFor(`${path.posix.basename(id, ".md")}${path.extname(name)}`);
  res.statusCode = 200;
  res.setHeader("Content-Type", isPdf ? "application/pdf" : "application/octet-stream");
  res.setHeader("Content-Disposition", isPdf ? disposition : disposition.replace(/^inline/, "attachment"));
  res.setHeader("Content-Security-Policy", PDF_RESPONSE_CSP);
  res.end(bytes);
}
