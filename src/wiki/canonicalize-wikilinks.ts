/**
 * @file src/wiki/canonicalize-wikilinks.ts
 * @description Rewrites `[[...]]` links so they name a page by its actual
 * Markdown filename, which is the form Obsidian resolves. The viewer, lint and
 * the link graph resolve a link by `slugify(target)`, so a model-written
 * `[[Argo CD]]` is a working link there but dead in Obsidian, whose
 * `[[target]]` is a filename lookup. The canonical form `[[argo-cd|Argo CD]]`
 * works in both and displays exactly what the original displayed.
 *
 * The helper is pure: it reads no disk, calls no model and holds no project
 * root. The caller supplies the page inventory it has verified. Links are
 * found and replaced through {@link findWikilinks} / {@link rewriteWikilinks},
 * the one production parser, so code, escapes, link text and destinations,
 * autolinks and reference definitions are never touched.
 *
 * RESOLUTION. A link target is resolved only by deterministic identity, in
 * this precedence (the viewer's own precedence, with titles added last):
 *  1. the target is already a filename stem: left as written;
 *  2. `slugify(target)` equals a filename stem;
 *  3. `slugify(target)` equals a slugified page alias;
 *  4. `slugify(target)` equals the slugified page title.
 * Nothing is guessed: no prefix, fuzzy or case-folded matching. A tier that
 * names more than one page is ambiguous.
 *
 * COLLISIONS. Two inventory paths sharing a stem (`concepts/a.md`,
 * `queries/a.md`) make that stem ambiguous: Obsidian would pick one by its own
 * rules and the wiki's readers would pick another. A path-qualified link
 * (`[[concepts/a]]`) is not read by lint, the viewer or the link graph, so the
 * helper never emits one: an ambiguous link is left unchanged and reported.
 * A path-qualified link written by someone else that names an inventory path
 * is left as written.
 *
 * LEFT UNCHANGED WITHOUT A DIAGNOSTIC. Targets carrying a heading or block
 * fragment (`#`, `^`) that are not themselves a filename stem: the fragment
 * cannot be verified against a page body here, and the viewer reads `#` as
 * part of the slug, so rewriting only the page part would change meaning.
 */

import { slugify } from "../utils/markdown.js";
import type MarkdownIt from "markdown-it";
import { findWikilinks, rewriteWikilinks, type WikilinkMatch } from "./wikilinks.js";
import { createWikilinkRecognizer } from "./wikilink-tokens.js";

/** One page of the verified inventory a link may resolve to. */
export interface WikilinkPage {
  /** Vault-relative path of the actual Markdown file, e.g. `concepts/argo-cd.md`. */
  path: string;
  /** The page title, when known. */
  title?: string;
  /** Alternative names the page answers to. */
  aliases?: readonly string[];
}

/** A link that was left as written, and why. */
export interface WikilinkDiagnostic {
  /** The link target as written, trimmed. */
  target: string;
  /** One-based line of the link in the supplied markdown. */
  line: number;
  /** `missing`: no page has this identity. `ambiguous`: more than one does, or the stem is shared. */
  reason: "missing" | "ambiguous";
}

/** One link that was actually rewritten. */
export interface WikilinkChange {
  /** One-based line of the link in the supplied markdown. */
  line: number;
  /** The link target before the rewrite, trimmed. */
  from: string;
  /** The link target after the rewrite: the extensionless filename. */
  to: string;
  /** The actual vault-relative Markdown path the link now names, `.md` included. */
  destination: string;
}

/** The rewritten text, each rewrite in document order, and the links left unresolved. */
export interface CanonicalizeWikilinksResult {
  /** The input itself, byte for byte, when `changes` is empty. */
  markdown: string;
  changes: readonly WikilinkChange[];
  diagnostics: readonly WikilinkDiagnostic[];
}

/**
 * Version of the resolution and rewrite rules above. Bumped whenever the same
 * input could produce different output, so a caller can record it with the
 * package version.
 */
export const CANONICALIZE_WIKILINKS_ALGORITHM_VERSION = 1;

const MARKDOWN_EXTENSION = ".md";
/** Characters that cannot be written inside a wikilink target. */
const UNWRITABLE_STEM = /[[\]|#^\n\r\0]/;
const FRAGMENT_MARKER = /[#^]/;
/** Traversal, absolute and drive syntax (`C:\x`, `C:/x`, drive-relative `C:x`) in a link target; checked before any normalization. */
const UNSAFE_TARGET = /\\|\0|^\/|^[A-Za-z]:(?!\s)|(^|\/)\.\.?(\/|$)/;

interface PageIndex {
  /** Stem to the paths carrying it. */
  stems: Map<string, Set<string>>;
  /** Case- and Unicode-normalized stem to its paths: filesystems and Obsidian may treat these as one name. */
  foldedStems: Map<string, Set<string>>;
  /** Slug of an alias or a title to the paths answering to it. */
  aliases: Map<string, Set<string>>;
  titles: Map<string, Set<string>>;
  /** Extensionless paths, for path-qualified links. */
  paths: Set<string>;
}

/** Which identities a link may be resolved by. `filename` stops after the slug-equals-stem tier. */
type MatchBy = "identity" | "filename";

type Resolution = { kind: "keep" } | { kind: "stem"; stem: string; destination: string } | { kind: "missing" | "ambiguous" };

/** The path's stem when it is a safe, vault-relative Markdown file, else null. */
function stemOfMarkdownPath(filePath: unknown): string | null {
  if (typeof filePath !== "string" || !filePath.endsWith(MARKDOWN_EXTENSION)) return null;
  if (UNSAFE_TARGET.test(filePath)) return null;
  const segments = filePath.split("/");
  if (segments.some((segment) => segment === "")) return null;
  const stem = segments[segments.length - 1]!.slice(0, -MARKDOWN_EXTENSION.length);
  return stem === "" || UNWRITABLE_STEM.test(stem) ? null : stem;
}

/** The name two stems share when the filesystem may not tell them apart. */
function foldStem(stem: string): string {
  return stem.normalize("NFC").toLowerCase();
}

/** Add `filePath` under `key`. */
function addTo(map: Map<string, Set<string>>, key: string, filePath: string): void {
  if (key === "") return;
  const bucket = map.get(key) ?? new Set<string>();
  bucket.add(filePath);
  map.set(key, bucket);
}

/** Index the inventory; entries that are not safe Markdown paths are not pages. */
function indexPages(pages: readonly WikilinkPage[]): PageIndex {
  const index: PageIndex = { stems: new Map(), foldedStems: new Map(), aliases: new Map(), titles: new Map(), paths: new Set() };
  for (const page of pages) {
    const stem = stemOfMarkdownPath(page?.path);
    if (stem === null) continue;
    addTo(index.stems, stem, page.path);
    addTo(index.foldedStems, foldStem(stem), page.path);
    index.paths.add(page.path.slice(0, -MARKDOWN_EXTENSION.length));
    if (typeof page.title === "string") addTo(index.titles, slugify(page.title), page.path);
    for (const alias of page.aliases ?? []) if (typeof alias === "string") addTo(index.aliases, slugify(alias), page.path);
  }
  return index;
}

/** The single stem a tier names, or why it does not name one. */
function resolveTier(paths: Set<string> | undefined, index: PageIndex): Resolution | null {
  if (!paths) return null;
  if (paths.size > 1) return { kind: "ambiguous" };
  const destination = [...paths][0]!;
  const stem = stemOfMarkdownPath(destination)!;
  // A stem shared with another directory, or differing only by case or Unicode form, is not a unique filename.
  return index.foldedStems.get(foldStem(stem))!.size > 1 ? { kind: "ambiguous" } : { kind: "stem", stem, destination };
}

/** The extensionless name a target asks for. */
function nameOf(target: string): string {
  return target.endsWith(MARKDOWN_EXTENSION) && target.length > MARKDOWN_EXTENSION.length
    ? target.slice(0, -MARKDOWN_EXTENSION.length) : target;
}

/** A target that already names a listed file, or that cannot be resolved by slug; null to go on to the slug tiers. */
function resolveLiteral(name: string, index: PageIndex): Resolution | null {
  // Only a slash-qualified path names a file apart from its stem; a top-level path is just a stem.
  if (name.includes("/") && index.paths.has(name)) return { kind: "keep" };
  if (index.stems.has(name)) {
    // Another file differing only by case or Unicode form makes even an exact stem ambiguous.
    return index.foldedStems.get(foldStem(name))!.size > 1 ? { kind: "ambiguous" } : { kind: "keep" };
  }
  return FRAGMENT_MARKER.test(name) ? { kind: "keep" } : null;
}

/** Decide what a link target names. */
function resolveTarget(target: string, index: PageIndex, matchBy: MatchBy): Resolution {
  if (UNSAFE_TARGET.test(target)) return { kind: "missing" };
  // The renderer slugifies the whole target, so `[[Foo.md]]` is the slug `foo-md`. Filename mode never
  // reinterprets `.md` or a path, because its inventory cannot show where that slug really points.
  if (matchBy === "filename" && (target.endsWith(MARKDOWN_EXTENSION) || target.includes("/"))) return { kind: "keep" };
  const name = nameOf(target);
  const literal = resolveLiteral(name, index);
  if (literal) return literal;
  const slug = slugify(name);
  const tiers = matchBy === "filename" ? [index.stems.get(slug)]
    : [index.stems.get(slug), index.aliases.get(slug), index.titles.get(slug)];
  for (const tier of tiers) {
    const resolution = resolveTier(tier, index);
    if (resolution) return resolution;
  }
  return { kind: "missing" };
}

/** The 0-based lines of `markdown` that are inside a table, read once from the viewer's own Markdown parser. */
type TableLines = (lineNumber: number) => boolean | "unknown";

let sharedTableParser: MarkdownIt | undefined;

/**
 * Which lines of `markdown` are table rows. The document is parsed at most once
 * and only when it contains a `|` at all, so ordinary pages cost nothing and a
 * page's cost does not grow with its number of links. Source with a lone CR
 * counts lines differently from {@link findWikilinks}, so there a table's
 * lines are not known and links near one are left as written.
 */
function tableRowsOf(markdown: string): Set<number> {
  const rows = new Set<number>();
  if (!markdown.includes("|")) return rows;
  sharedTableParser ??= createWikilinkRecognizer();
  for (const token of sharedTableParser.parse(markdown, {})) {
    if (token.type !== "table_open" || !token.map) continue;
    for (let line = token.map[0]; line < token.map[1]; line += 1) rows.add(line);
  }
  return rows;
}

function tableLinesOf(markdown: string, rows: Set<number>): TableLines {
  const hasTable = rows.size > 0;
  const linesDiffer = /\r(?!\n)/.test(markdown);
  return (lineNumber) => (hasTable && linesDiffer ? "unknown" : rows.has(lineNumber));
}

/**
 * The canonical link text, keeping an explicit label verbatim and a bare
 * link's visible text, or null when the link's place is not known.
 * In a table row a raw `|` would split the cell, so the alias separator is
 * written `\|` there, which the table reads back as `|`; elsewhere it is raw
 * unless the author already escaped it.
 */
function canonicalLink(link: WikilinkMatch, stem: string, inTable: boolean | "unknown"): string | null {
  if (inTable === "unknown") return null;
  const bar = link.inner.indexOf("|");
  const explicit = bar < 0 ? "" : link.inner.slice(bar + 1);
  // A bare or empty-labelled link displays its trimmed target; keep that text.
  const visible = explicit.trim() === "" ? link.target : explicit;
  const isEscaped = bar > 0 && link.inner[bar - 1] === "\\";
  return `[[${stem}${inTable || isEscaped ? "\\|" : "|"}${visible}]]`;
}

/** The one body of both entry points. */
function canonicalize(markdown: string, pages: readonly WikilinkPage[], matchBy: MatchBy): CanonicalizeWikilinksResult {
  const index = indexPages(pages);
  const diagnostics: WikilinkDiagnostic[] = [];
  const changes: WikilinkChange[] = [];
  const originalRows = tableRowsOf(markdown);
  const tableLines = tableLinesOf(markdown, originalRows);
  const expectedTargets: string[] = [];
  const rewritten = rewriteWikilinks(markdown, (link) => {
    const resolution = resolveTarget(link.target, index, matchBy);
    expectedTargets.push(link.target);
    if (resolution.kind === "keep") return undefined;
    if (resolution.kind === "stem") {
      const replacement = canonicalLink(link, resolution.stem, tableLines(link.line - 1));
      if (replacement === null) return undefined;
      changes.push({ line: link.line, from: link.target, to: resolution.stem, destination: resolution.destination });
      expectedTargets[expectedTargets.length - 1] = resolution.stem;
      return replacement;
    }
    diagnostics.push({ target: link.target, line: link.line, reason: resolution.kind });
    return undefined;
  });
  if (changes.length > 0 && !preservesStructure(rewritten, expectedTargets, originalRows)) {
    return { markdown, changes: [], diagnostics };
  }
  return { markdown: rewritten, changes, diagnostics };
}

/**
 * Whether the rewritten text still reads as the same document: the production
 * recognizer finds exactly the expected links, in order, and no line became a
 * table row that was not one before. An inserted `|` can turn a neighbouring
 * paragraph line such as `---|---` into a table header, which swallows links;
 * rather than guess which links are safe, the caller then gets the input back
 * unchanged. Two parses regardless of how many links the page has.
 */
function preservesStructure(rewritten: string, expectedTargets: readonly string[], originalRows: Set<number>): boolean {
  const found = findWikilinks(rewritten);
  if (found.length !== expectedTargets.length) return false;
  if (found.some((link, i) => link.target !== expectedTargets[i])) return false;
  const rows = tableRowsOf(rewritten);
  if (rows.size !== originalRows.size) return false;
  for (const row of rows) if (!originalRows.has(row)) return false;
  return true;
}

/**
 * Rewrite wikilinks in `markdown` to name pages by their Markdown filename.
 * Links that cannot be resolved deterministically are left exactly as written
 * and reported with the line they are on.
 *
 * @param markdown - Page body (or any Markdown); lines are counted within it.
 * @param pages - The verified page inventory: vault-relative `.md` paths with optional title and aliases.
 * @returns The rewritten text, one change per actual rewrite, and one diagnostic per link left unresolved.
 */
export function canonicalizeWikilinks(markdown: string, pages: readonly WikilinkPage[]): CanonicalizeWikilinksResult {
  return canonicalize(markdown, pages, "identity");
}

/**
 * {@link canonicalizeWikilinks} for an inventory that may be incomplete: a
 * link is resolved only when its slug equals a listed filename stem, never by
 * title or alias, because an unlisted page could own that title or alias's
 * slug as its real filename. Targets ending in `.md` or containing `/` are
 * left untouched, since the renderer reads them as other slugs. Not exported
 * from the package.
 */
export function canonicalizeWikilinksByFilename(markdown: string, pages: readonly WikilinkPage[]): CanonicalizeWikilinksResult {
  return canonicalize(markdown, pages, "filename");
}
