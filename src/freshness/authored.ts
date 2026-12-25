/**
 * Freshness for AUTHORED pages: pages a caller wrote and then attested against
 * exact source versions (see `sources/attest.ts`).
 *
 * An attestation is a caller's declaration, not model extraction and not a
 * certification, so it is judged on its own terms and kept apart from the
 * `concepts` ownership the compiler writes:
 *
 *   - `unverified` when the page text no longer matches the attested page hash,
 *     or when a source the page declares has no attestation left (its state
 *     entry was removed): the attestation no longer covers this artifact, so
 *     nothing can be said;
 *   - `stale` when any attested source changed or is missing;
 *   - `fresh` only when the page and every attested source are unchanged.
 *
 * Everything here is pure over a {@link FreshnessSnapshot}, except
 * {@link hashAttestedPages}, which does the one confined read per attested page.
 */

import { createHash } from "node:crypto";
import { readConfinedWikiPage } from "../compiler/confined-wiki-read.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import type { WikiState } from "../utils/types.js";
import type { FreshnessSnapshot, FreshnessStatus } from "./types.js";

/** One attested dependency of an authored page, as seen in a snapshot. */
interface AuthoredOwner {
  file: string;
  /** Page hash the caller attested for this dependency. */
  attestedPageHash: string;
  /** False when the source file is missing or could not be read safely. */
  exists: boolean;
  /** True when the source exists but no longer has the attested hash. */
  changed: boolean;
}

/** SHA-256 of page text, matching how the compiler hashes source files. */
export function hashPageText(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Attested dependencies of `slug`, or an empty list when it has none. */
function authoredOwnersOf(slug: string, snapshot: FreshnessSnapshot): AuthoredOwner[] {
  const owners: AuthoredOwner[] = [];
  for (const [file, source] of Object.entries(snapshot.sources)) {
    const attestation = source.authored?.[slug];
    if (!attestation) continue;
    owners.push({
      file,
      attestedPageHash: attestation.pageHash,
      exists: source.exists,
      changed: source.exists && source.currentHash !== attestation.sourceHash,
    });
  }
  return owners;
}

/** The page whose authored freshness is being asked for. */
export interface AuthoredPageRef {
  slug: string;
  pageDirectory: string;
  frontmatter: Record<string, unknown>;
}

/** Source filenames a page declares in its frontmatter. */
function declaredSourcesOf(frontmatter: Record<string, unknown>): string[] {
  const sources = frontmatter.sources;
  return Array.isArray(sources) ? sources.filter((s): s is string => typeof s === "string") : [];
}

/**
 * True when the attestation still covers this page: the page file has the
 * attested hash, and every source it declares still has an attestation. The
 * second half matters when a source's state entry is removed: the survivors
 * alone must not make the page look fresh.
 */
function attestationCoversPage(page: AuthoredPageRef, owners: AuthoredOwner[], snapshot: FreshnessSnapshot): boolean {
  const currentPageHash = snapshot.authoredPageHashes?.[page.slug] ?? null;
  if (currentPageHash === null) return false;
  if (!owners.every((owner) => owner.attestedPageHash === currentPageHash)) return false;
  const attestedFiles = new Set(owners.map((owner) => owner.file));
  return declaredSourcesOf(page.frontmatter).every((file) => attestedFiles.has(file));
}

/**
 * Freshness of an authored page, or null when the page has no attestation and
 * the ordinary ownership rules apply. Only concept pages can be attested, so any
 * other directory is never authored.
 */
export function classifyAuthored(page: AuthoredPageRef, snapshot: FreshnessSnapshot): FreshnessStatus | null {
  if (page.pageDirectory !== "concepts") return null;
  const owners = authoredOwnersOf(page.slug, snapshot);
  if (owners.length === 0) return null;
  if (!attestationCoversPage(page, owners, snapshot)) return "unverified";
  return owners.some((owner) => !owner.exists || owner.changed) ? "stale" : "fresh";
}

/** What an export or report needs to say about one page's attestation. */
export interface AttestationSummary {
  pageHash: string;
  attestedAt: string;
  attestedBy?: string;
  /** Attested hash per source filename. */
  sourceHashes: Record<string, string>;
}

/** The attestation recorded for `slug`, or null when it has none. */
export function attestationSummaryOf(slug: string, snapshot: FreshnessSnapshot): AttestationSummary | null {
  let summary: AttestationSummary | null = null;
  for (const [file, source] of Object.entries(snapshot.sources)) {
    const attestation = source.authored?.[slug];
    if (!attestation) continue;
    summary ??= {
      pageHash: attestation.pageHash,
      attestedAt: attestation.attestedAt,
      ...(attestation.attestedBy !== undefined ? { attestedBy: attestation.attestedBy } : {}),
      sourceHashes: {},
    };
    summary.sourceHashes[file] = attestation.sourceHash;
  }
  return summary;
}

/** Slugs of every page that has at least one attestation in `state`. */
export function attestedSlugs(state: WikiState): string[] {
  const slugs = new Set<string>();
  for (const source of Object.values(state.sources)) {
    for (const slug of Object.keys(source.authored ?? {})) slugs.add(slug);
  }
  return [...slugs];
}

/**
 * Hash each named attested page once for a snapshot, through the confined page
 * read, so a symlinked page that escapes `wiki/concepts` is never hashed.
 *
 * @param root - Project root directory.
 * @param slugs - Attested page slugs, from {@link attestedSlugs}.
 */
export async function hashAttestedPages(root: string, slugs: string[]): Promise<Record<string, string | null>> {
  const hashes: Record<string, string | null> = {};
  for (const slug of slugs) {
    const read = await readConfinedWikiPage(root, CONCEPTS_DIR, slug);
    hashes[slug] = "content" in read ? hashPageText(read.content) : null;
  }
  return hashes;
}
