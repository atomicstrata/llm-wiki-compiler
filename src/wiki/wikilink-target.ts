/**
 * Canonical wikilink targets preserve explicit page identities. Bare titles
 * retain historical slug normalization; an explicit default-page prefix
 * denotes an exact identity, never permission to try a different namespace.
 */
import { slugify } from "../utils/markdown.js";
import { isReservedNamespace, parseQualifiedPageId } from "../utils/page-id.js";

const DEFAULT_PAGE_PREFIX = /^(?:concepts|queries)\//i;

/** Normalize a bare title while retaining qualified and invalid path spelling. */
export function normalizeWikilinkTarget(target: string): string {
  const trimmed = target.trim();
  return DEFAULT_PAGE_PREFIX.test(trimmed) ? trimmed : slugify(trimmed);
}

/** Accept canonical bare targets or exact default-page identities in audit data. */
export function isCanonicalWikilinkTarget(target: string): boolean {
  if (!target.includes("/")) return slugify(target) === target;
  const qualified = parseQualifiedPageId(target);
  return target === target.trim() && qualified !== null && isReservedNamespace(qualified.namespace);
}

/** Parse an exact default-page identity; any other namespace or malformed path yields null. */
export function parseDefaultPageTarget(target: string): { namespace: "concepts" | "queries"; pagePart: string } | null {
  const parsed = parseQualifiedPageId(target);
  if (!parsed || !isReservedNamespace(parsed.namespace)) return null;
  return { namespace: parsed.namespace as "concepts" | "queries", pagePart: parsed.pagePart };
}
