/**
 * @file test/batch/authored-fixture.ts
 * @description Shared constants for the batch tests of an attested authored
 * page: the source naming two concepts, the hand-written page for the first,
 * the per-case timeout and compile options, and the per-test provider and
 * project cleanup hooks.
 */

import { createHash } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { vi } from "bun:test";
import { createWiki } from "../../src/index.js";
import { afterEach, beforeEach } from "../config/storage-profile-hooks.js";
import { freshRoot, sourceNaming, useTestProvider, writeSources } from "./helpers.js";

export const TIMEOUT_MS = 900_000;
export const OFF = { embeddings: false } as const;
export const SOURCE_TEXT = sourceNaming("S", "Alpha", "Beta");
export const PAGE_TEXT = "---\ntitle: Alpha\nsummary: authored\nsources: [s.md]\n---\nWritten by hand.\n";
export const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A fresh plain project holding s.md (Alpha, Beta), any `extra` sources, and the authored alpha page, not yet attested. */
export async function writeAuthoredProject(label: string, extra: Record<string, string> = {}): Promise<string> {
  const root = await freshRoot(label);
  await writeSources(root, { "s.md": SOURCE_TEXT, ...extra });
  await writeFile(path.join(root, "wiki", "concepts", "alpha.md"), PAGE_TEXT);
  return root;
}

/** Attest the authored alpha page against s.md at `root`. */
export const attestAuthored = (root: string) =>
  createWiki({ root }).attestPageSources({ page: "alpha", pageHash: sha(PAGE_TEXT), sources: [{ file: "s.md", hash: sha(SOURCE_TEXT) }] });

/** Register the per-test provider setup and the cleanup of the project root `currentRoot()` names. */
export function registerAuthoredHooks(currentRoot: () => string): void {
  beforeEach(() => useTestProvider());
  afterEach(async () => {
    vi.restoreAllMocks();
    const root = currentRoot();
    if (root) await rm(root, { recursive: true, force: true });
  });
}
