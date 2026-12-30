/**
 * Shared utilities for session adapters.
 *
 * These helpers are used by multiple adapters to avoid code duplication
 * for common operations like title truncation and JSON file parsing.
 */

import { slugify } from "../utils/markdown.js";

/** Maximum title characters before truncation with an ellipsis. */
const MAX_TITLE_CHARS = 80;

/**
 * Truncate a string to `MAX_TITLE_CHARS` and append an ellipsis if needed.
 * @param text - The input string to truncate.
 */
function truncateTitle(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_TITLE_CHARS
    ? trimmed.slice(0, MAX_TITLE_CHARS).trimEnd() + "…"
    : trimmed;
}

/**
 * Derive a session title: `rawTitle`, or else the first line of
 * `firstUserContent`, or else `defaultTitle`. A title also names the file, so a
 * candidate without a letter or digit, such as a line of emoji, is passed over
 * when a later line has one. Without any such line, the title or the first line
 * stays as it is, and saving it is refused.
 *
 * @param rawTitle - The title in the export, which is not checked: anything but text counts as no title.
 * @param firstUserContent - Content of the first user turn (for fallback).
 * @param defaultTitle - Adapter-specific default (e.g. "Claude Session").
 */
export function resolveSessionTitle(
  rawTitle: unknown,
  firstUserContent: string | undefined,
  defaultTitle: string,
): string {
  const candidates = [typeof rawTitle === "string" ? rawTitle : "", ...(firstUserContent ?? "").split("\n")].map(truncateTitle);
  const [title, firstLine] = candidates;
  return candidates.find((candidate) => slugify(candidate) !== "") ?? (title || firstLine || defaultTitle);
}

/**
 * Parse JSON from `raw`, throwing an actionable error on failure.
 * @param raw - Raw JSON string.
 * @param filePath - Used in the error message to identify the file.
 */
export function parseJsonOrThrow(raw: string, filePath: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in session file: ${filePath}`);
  }
}
