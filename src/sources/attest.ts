/**
 * Register a caller's attestation that one AUTHORED default-profile concept page
 * was written from exact versions of named source files.
 *
 * This is the supported way for a page the compiler did not generate to take
 * part in source freshness. It records a declaration and nothing more:
 *
 *   - it is not model extraction: no concept is extracted and `concepts`
 *     ownership is never written, so compile, orphan pruning and `rm` leave the
 *     page alone;
 *   - it is not a certification: the compiler checks only that the named page
 *     and sources had the supplied hashes at registration. Whether the page text
 *     faithfully reflects those sources is the caller's claim.
 *
 * The caller names the page and supplies the page hash and each source hash it
 * used. Any missing or mismatched reference refuses the whole registration, so
 * prewritten frontmatter is never blessed by accident. Registering again for the
 * same page replaces its dependency set exactly.
 */

import path from "node:path";
import { readConfinedWikiPage } from "../compiler/confined-wiki-read.js";
import { hashPageText } from "../freshness/authored.js";
import { hashSourceInsideRoot } from "../freshness/index.js";
import { withOrdinaryMutationLock } from "../operation-bundles/with-mutation-lock.js";
import { isSafeFilenameComponent } from "../profile/identity.js";
import { CONCEPTS_DIR } from "../utils/constants.js";
import { parseFrontmatter } from "../utils/markdown.js";
import { readStateClassified, writeState } from "../utils/state.js";
import type { SourceAttestation, SourceState, WikiState } from "../utils/types.js";

/** Upper bound on sources one page may attest, so a request stays reviewable. */
const MAX_ATTESTED_SOURCES = 64;
/** Upper bound on the free-text attester label. */
const MAX_ATTESTED_BY_LENGTH = 120;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const DEFAULT_PAGE_DIRECTORY = "concepts";

/** Why a registration was refused; stable for callers to branch on. */
export type AttestationRefusal =
  | "unsupported-target"
  | "invalid-request"
  | "page-missing"
  | "page-hash-mismatch"
  | "page-compiler-owned"
  | "frontmatter-sources-mismatch"
  | "source-missing"
  | "source-hash-mismatch"
  | "state-unavailable";

/** A registration that was refused; nothing was written. */
export class AttestationRefusedError extends Error {
  constructor(readonly reason: AttestationRefusal, message: string) {
    super(message);
    this.name = "AttestationRefusedError";
  }
}

/** One source version the caller says the page was authored from. */
export interface AttestedSourceRef {
  /** Source filename under `sources/`. */
  file: string;
  /** SHA-256 (lowercase hex) of that source file as the caller used it. */
  hash: string;
}

/** Input for {@link attestPageSources}. */
export interface AttestPageSourcesInput {
  /** Page slug, or `concepts/<slug>`. Only default-profile concept pages are supported. */
  page: string;
  /** SHA-256 (lowercase hex) of the authored page file being attested. */
  pageHash: string;
  /** The exact source versions the caller attests the page was written from. */
  sources: AttestedSourceRef[];
  /** Optional label for who or what is attesting. */
  attestedBy?: string;
}

/** Outcome of a successful registration. */
export interface AttestPageSourcesResult {
  slug: string;
  pagePath: string;
  pageHash: string;
  sources: AttestedSourceRef[];
  attestedAt: string;
  attestedBy?: string;
  /** Sources that were attested for this page before and no longer are. */
  removedSources: string[];
}

function refuse(reason: AttestationRefusal, message: string): never {
  throw new AttestationRefusedError(reason, message);
}

/** Resolve the page reference to a default-profile concept slug, or refuse. */
function resolveSlug(page: string): string {
  const parts = page.split("/");
  if (parts.length === 2 && parts[0] !== DEFAULT_PAGE_DIRECTORY) {
    refuse("unsupported-target", `Only default-profile concept pages can be attested; got "${page}".`);
  }
  const slug = parts.length === 2 ? parts[1] : page;
  if (parts.length > 2 || !isSafeFilenameComponent(slug)) {
    refuse("unsupported-target", `"${page}" is not a concept page slug.`);
  }
  return slug;
}

/** Check the request shape before touching the project. */
function validateRequest(input: AttestPageSourcesInput): void {
  if (!SHA256_HEX.test(input.pageHash)) refuse("invalid-request", "pageHash must be a lowercase SHA-256 hex digest.");
  const files = input.sources.map((source) => source.file);
  if (files.length === 0) refuse("invalid-request", "At least one source must be attested.");
  if (files.length > MAX_ATTESTED_SOURCES) refuse("invalid-request", `At most ${MAX_ATTESTED_SOURCES} sources may be attested.`);
  if (new Set(files).size !== files.length) refuse("invalid-request", "Each source may be attested once.");
  if (input.sources.some((source) => !SHA256_HEX.test(source.hash))) {
    refuse("invalid-request", "Every source hash must be a lowercase SHA-256 hex digest.");
  }
  const label = input.attestedBy;
  if (label !== undefined && (label.length === 0 || label.length > MAX_ATTESTED_BY_LENGTH)) {
    refuse("invalid-request", `attestedBy must be 1 to ${MAX_ATTESTED_BY_LENGTH} characters.`);
  }
}

/** Read the page and confirm it is the artifact the caller hashed and declared. */
async function verifyPage(root: string, slug: string, input: AttestPageSourcesInput): Promise<void> {
  const read = await readConfinedWikiPage(root, CONCEPTS_DIR, slug);
  if (!("content" in read)) refuse("page-missing", `No readable concept page "${slug}".`);
  if (hashPageText(read.content) !== input.pageHash) {
    refuse("page-hash-mismatch", `Page "${slug}" does not have the supplied hash; it changed or the hash is wrong.`);
  }
  const { meta } = parseFrontmatter(read.content);
  if (meta.orphaned === true) refuse("unsupported-target", `Page "${slug}" is orphaned.`);
  const declared = Array.isArray(meta.sources) ? meta.sources.filter((s): s is string => typeof s === "string") : [];
  const attested = input.sources.map((source) => source.file);
  const sameSet = declared.length === attested.length && attested.every((file) => declared.includes(file));
  if (!sameSet) {
    refuse("frontmatter-sources-mismatch", `Page "${slug}" frontmatter sources do not equal the attested sources.`);
  }
}

/** Confirm every attested source exists inside sources/ at the supplied hash. */
async function verifySources(root: string, sources: AttestedSourceRef[]): Promise<void> {
  for (const source of sources) {
    const currentHash = await hashSourceInsideRoot(root, source.file);
    if (currentHash === null) refuse("source-missing", `Source "${source.file}" is missing or not readable inside sources/.`);
    if (currentHash !== source.hash) {
      refuse("source-hash-mismatch", `Source "${source.file}" does not have the supplied hash.`);
    }
  }
}

/** Load state for a write, refusing rather than overwriting an unreadable one. */
async function loadStateForAttestation(root: string, slug: string): Promise<WikiState> {
  const { status, state } = await readStateClassified(root);
  if (status === "corrupt" || status === "too-new") {
    refuse("state-unavailable", `state.json is ${status}; attestation would overwrite it.`);
  }
  const compilerOwned =
    Object.values(state.sources).some((source) => source.concepts.includes(slug)) ||
    (state.frozenSlugs ?? []).includes(slug);
  if (compilerOwned) {
    refuse("page-compiler-owned", `Page "${slug}" is owned by compiled sources and cannot be attested.`);
  }
  return state;
}

/** Remove this page's previous attestations; returns the sources that held one. */
function clearAttestations(state: WikiState, slug: string): string[] {
  const cleared: string[] = [];
  for (const [file, source] of Object.entries(state.sources)) {
    if (!source.authored?.[slug]) continue;
    const { [slug]: _removed, ...rest } = source.authored;
    state.sources[file] = withAuthored(source, rest);
    cleared.push(file);
  }
  return cleared;
}

/** Return `source` carrying `authored`, dropping the field when it is empty. */
function withAuthored(source: SourceState, authored: Record<string, SourceAttestation>): SourceState {
  const { authored: _previous, ...rest } = source;
  return Object.keys(authored).length > 0 ? { ...rest, authored } : rest;
}

/** Compiler fields of an entry no compile has processed: no hash can match, so the compiler sees the source as changed. */
const NEVER_COMPILED_ENTRY: SourceState = { hash: "", concepts: [], compiledAt: "" };

/**
 * The entry an attestation is attached to. Attestation records the authored
 * page's freshness in `authored` and never advances compiler progress: an
 * existing entry keeps its `hash`, `concepts` and `compiledAt` exactly, even with
 * zero concepts, because they say which source version a compile processed. A
 * source with no entry gets one that no compile has touched, so the next compile
 * and `status` still see it as pending work.
 */
function entryForAttestation(existing: SourceState | undefined): SourceState {
  return existing ?? NEVER_COMPILED_ENTRY;
}

/** Apply the verified attestation to `state` in place. */
function applyAttestation(state: WikiState, slug: string, input: AttestPageSourcesInput, attestedAt: string): string[] {
  const previous = clearAttestations(state, slug);
  for (const source of input.sources) {
    const entry = entryForAttestation(state.sources[source.file]);
    const attestation: SourceAttestation = {
      pageHash: input.pageHash,
      sourceHash: source.hash,
      attestedAt,
      ...(input.attestedBy !== undefined ? { attestedBy: input.attestedBy } : {}),
    };
    state.sources[source.file] = withAuthored(entry, { ...entry.authored, [slug]: attestation });
  }
  const kept = new Set(input.sources.map((source) => source.file));
  return previous.filter((file) => !kept.has(file)).sort();
}

/**
 * Register (or replace) the attested source dependencies of one authored page.
 * Holds the project mutation lock across verification and the single state write.
 *
 * @param root - Project root directory.
 * @param input - The page, its hash, and the exact source versions attested.
 * @returns What was recorded.
 * @throws AttestationRefusedError when any reference is missing, mismatched or unsupported.
 */
export async function attestPageSources(root: string, input: AttestPageSourcesInput): Promise<AttestPageSourcesResult> {
  validateRequest(input);
  const slug = resolveSlug(input.page);
  return withOrdinaryMutationLock(root, async () => {
    await verifyPage(root, slug, input);
    await verifySources(root, input.sources);
    const state = await loadStateForAttestation(root, slug);
    const attestedAt = new Date().toISOString();
    const removedSources = applyAttestation(state, slug, input, attestedAt);
    await writeState(root, state);
    return {
      slug,
      pagePath: path.posix.join(CONCEPTS_DIR, `${slug}.md`),
      pageHash: input.pageHash,
      sources: input.sources.map((source) => ({ file: source.file, hash: source.hash })),
      attestedAt,
      ...(input.attestedBy !== undefined ? { attestedBy: input.attestedBy } : {}),
      removedSources,
    };
  });
}
