/**
 * @file src/sources/removal-reach.ts
 * @description PURE: which pages and proposals go with a source, and what
 * still names it afterwards. `removal-plan.ts` splits the pages the compile
 * state says the source owns; this adds what state alone does not show.
 *
 * - A compiled page can LIST the source although state no longer connects
 *   them: an orphaned page, one whose first compile was interrupted, or one
 *   that was due for a rewrite without this source and has not had it.
 * - A SEED page is written from other pages, seed pages included, and names no
 *   source. Nothing records which pages those were, and the schema may have
 *   changed since. So every seed page goes with a source that has pages; the
 *   next compile writes them all again, as every compile does.
 * - A page a person attested as their own never goes. Neither does anything
 *   else that names the source, such as a saved answer or a typed page: it is
 *   reported, because nothing would write it again.
 */

import path from "node:path";
import type { CandidateFileEntry } from "../compiler/candidate-read.js";
import { attestedSlugs } from "../freshness/authored.js";
import type { SeedPage } from "../schema/index.js";
import type { ReviewCandidate, WikiState } from "../utils/types.js";
import { extractCitations, parseFrontmatter, slugify } from "../utils/markdown.js";
import { findWikilinks } from "../wiki/wikilinks.js";

/** One wiki page as read from disk: its id (`concepts/alpha`) and its text. */
export interface ReachPage { readonly id: string; readonly content: string }

/** What a project holds, as read before a removal. */
export interface ProjectRecords {
  readonly pages: readonly ReachPage[];
  readonly seeds: readonly SeedPage[];
  readonly candidates: readonly ReviewCandidate[];
  readonly state: WikiState;
  /** Ids of the source files there are. */
  readonly sources: readonly string[];
}

/** The concept pages that go, by slug. */
export interface PagesReached {
  /** No other source supports them, so they stay gone. */
  readonly removed: string[];
  /** Another source owns them too, so they have to be written again. */
  readonly shared: string[];
  /** Seed pages no other source owns; every compile that writes pages writes them. */
  readonly seeds: string[];
  /** Which of these pages each source accounts for, by source; the state may not say so yet. */
  readonly owners: ReadonlyMap<string, readonly string[]>;
}

/** The concept slug of a page id, or undefined for a page of another folder. */
const conceptSlug = (id: string): string | undefined => (path.posix.dirname(id) === "concepts" ? path.posix.basename(id) : undefined);

/** The sources a page's frontmatter lists. */
function listedSources(meta: Record<string, unknown>): string[] {
  return Array.isArray(meta.sources) ? meta.sources.filter((name): name is string => typeof name === "string") : [];
}

/** One concept page: its slug, the sources it lists, and who wrote it. */
interface ConceptPage {
  readonly slug: string;
  readonly sources: string[];
  readonly orphaned: boolean;
  /** A compile wrote it: it carries the compiler's mark, is orphaned, or a source owns it. */
  readonly compiled: boolean;
}

/** The concept pages among `pages`; `owned` holds the slugs the compile state gives a source. */
function conceptPages(pages: readonly ReachPage[], owned: ReadonlySet<string>): ConceptPage[] {
  return pages.flatMap(({ id, content }) => {
    const slug = conceptSlug(id);
    if (slug === undefined) return [];
    const { meta } = parseFrontmatter(content);
    const orphaned = meta.orphaned === true;
    return [{ slug, sources: listedSources(meta), orphaned, compiled: orphaned || meta.promptVersion !== undefined || owned.has(slug) }];
  });
}

/** The slugs each source owns, by source. */
const ownedSlugs = (state: WikiState): Map<string, Set<string>> =>
  new Map(Object.entries(state.sources).map(([file, entry]) => [file, new Set(entry.concepts)]));

/** Whether `candidate` is a proposal for the concept page of its slug, and not a saved answer. */
const isForConceptPage = (candidate: ReviewCandidate): boolean =>
  !candidate.targetEntityType && (candidate.targetDirectory ?? "concepts") === "concepts" && !candidate.candidateKind;

/**
 * Who owns what once a page that lists `sourceFile`, and a compiled proposal
 * for such a page, count for the sources they list and that still exist. State
 * can lack that: a compile held for review records a source as done without its
 * pages, and a `--review` compile does not record it at all. An orphaned page counts for `sourceFile` alone; the others have given it up.
 */
function ownersByListing(sourceFile: string, concepts: readonly ConceptPage[], { state, candidates, sources: existing }: ProjectRecords): Map<string, Set<string>> {
  const owners = ownedSlugs(state);
  const mine = owners.get(sourceFile) ?? new Set<string>();
  owners.set(sourceFile, mine);
  const listing = concepts.filter((page) => page.compiled && page.sources.includes(sourceFile));
  for (const { slug } of listing) mine.add(slug);
  const proposed = candidates.filter((candidate) => mine.has(candidate.slug) && isForConceptPage(candidate) && candidate.reviewMode !== "imported");
  for (const { slug, sources } of [...listing.filter(({ orphaned }) => !orphaned), ...proposed]) {
    for (const file of sources) if (existing.includes(file)) owners.set(file, (owners.get(file) ?? new Set()).add(slug));
  }
  return owners;
}

/**
 * Which concept slugs may go: not a page a person attested or wrote. Decided
 * by the page a name opens, which on some disks is one spelled in another case.
 */
function mayGo(concepts: readonly ConceptPage[], state: WikiState): (slug: string) => boolean {
  const exact = new Map(concepts.map((page) => [page.slug, page]));
  const anyCase = new Map(concepts.map((page) => [page.slug.toLowerCase(), page]));
  const opened = (slug: string): ConceptPage | undefined => exact.get(slug) ?? anyCase.get(slug.toLowerCase());
  const attested = attestedSlugs(state);
  const attestedPages = new Set(attested.map(opened));
  return (slug) => {
    const page = opened(slug);
    return page === undefined ? !attested.includes(slug) : page.compiled && !attestedPages.has(page);
  };
}

/** Every concept page that goes with `sourceFile`. */
export function pagesReached(sourceFile: string, project: ProjectRecords): PagesReached {
  const { pages, seeds, state } = project;
  const concepts = conceptPages(pages, new Set([...ownedSlugs(state).values()].flatMap((slugs) => [...slugs])));
  const goes = mayGo(concepts, state);
  const owners = ownersByListing(sourceFile, concepts, project);
  const own = new Set([...owners.get(sourceFile)!].filter(goes));
  const written = own.size === 0 ? [] : seeds.map(({ title }) => slugify(title)).filter(goes);
  const all = [...new Set([...own, ...written])];
  owners.delete(sourceFile);
  const others = new Set([...owners.values()].flatMap((slugs) => [...slugs]));
  const alone = all.filter((slug) => !others.has(slug));
  const shared = all.filter((slug) => others.has(slug));
  return {
    shared, removed: alone.filter((slug) => !written.includes(slug)), seeds: alone.filter((slug) => written.includes(slug)),
    owners: new Map([[sourceFile, [...own]], ...[...owners].map(([file, slugs]) => [file, shared.filter((slug) => slugs.has(slug))] as const)]),
  };
}

/**
 * Ids of the generated pages, among those that stay, that list no source and
 * that no declared seed page accounts for: seed pages the schema has since
 * dropped. Nothing records what they were written from, so they may repeat any source.
 */
export function unaccountedPages(pages: readonly ReachPage[], seeds: readonly SeedPage[], gone: ReadonlySet<string>): string[] {
  const declared = new Set(seeds.map(({ title }) => slugify(title)));
  return conceptPages(pages, new Set())
    .filter(({ slug, sources, compiled }) => compiled && sources.length === 0 && !gone.has(slug) && !declared.has(slug))
    .map(({ slug }) => `concepts/${slug}`);
}

/** The page an index line is about: its first link. Links inside a title or summary say nothing about the index. */
const INDEX_ENTRY = /^- \*\*\[\[([^|\]]+)\|/gm;

/** Folders whose pages an index line names without the folder. Typed pages have lines of another form. */
const INDEXED_BY_NAME = ["concepts", "queries"];

/** Whether an index lists a page there is none of. As the lines give no folder, pages of one name are counted. */
export function listsMissingPage(index: string, pages: readonly ReachPage[]): boolean {
  const listed = [...index.matchAll(INDEX_ENTRY)].map(([, slug]) => slug!);
  const count = (names: readonly string[], name: string): number => names.filter((other) => other === name).length;
  const present = pages.filter(({ id }) => INDEXED_BY_NAME.includes(path.posix.dirname(id))).map(({ id }) => path.posix.basename(id));
  return [...new Set(listed)].some((slug) => count(listed, slug) > count(present, slug));
}

/** Slugs of the pages a page's frontmatter says it is contradicted by. */
function contradictingSlugs(meta: Record<string, unknown>): unknown[] {
  return Array.isArray(meta.contradictedBy) ? meta.contradictedBy.map((ref: { slug?: unknown } | null) => ref?.slug) : [];
}

/** Whether a page's text names `sourceFile`, or links to or records a contradiction with a page in `gone`. */
function stillNames(content: string, sourceFile: string, gone: ReadonlySet<string>): boolean {
  const { meta, body } = parseFrontmatter(content);
  return listedSources(meta).includes(sourceFile) || extractCitations(body).includes(sourceFile)
    || contradictingSlugs(meta).some((slug) => typeof slug === "string" && gone.has(slug))
    || findWikilinks(body).some((link) => gone.has(slugify(path.posix.basename(link.target))));
}

/** Ids of the pages, among those that stay, that name the source or a page in `gone`. */
export function pagesStillNaming(sourceFile: string, pages: readonly ReachPage[], gone: ReadonlySet<string>): string[] {
  return pages.filter(({ id, content }) => !gone.has(conceptSlug(id) ?? "") && stillNames(content, sourceFile, gone)).map(({ id }) => id);
}

/** The slugs among `reached` a proposal can be out of date for: not a seed page that was never written. */
export function proposalTargets(sourceFile: string, reached: PagesReached, pages: readonly ReachPage[]): Set<string> {
  const there = new Set(pages.map(({ id }) => conceptSlug(id)));
  const own = reached.owners.get(sourceFile) ?? [];
  return new Set([...own, ...[...reached.shared, ...reached.seeds].filter((slug) => there.has(slug))]);
}

/** The pending proposals a removal deletes, as the files they were read from, and the file ids of those it names. */
export interface ProposalsReached { readonly goes: CandidateFileEntry[]; readonly stays: string[] }

/**
 * The pending proposals that go with `sourceFile`, and those that name it and
 * stay. A compiled proposal for a page that goes, goes with it: the
 * page no longer matches what the proposal recorded, so every later compile
 * would hold the rewritten page for review. A record whose id is not its file's
 * name is left alone, as every other command refuses to change it. An imported draft
 * always stays, as it may be a person's own work, and is named; the next
 * compile puts the page it writes in its place and holds that for review.
 */
export function proposalsReached(sourceFile: string, entries: readonly CandidateFileEntry[], gone: ReadonlySet<string>): ProposalsReached {
  const forGonePage = (candidate: ReviewCandidate): boolean => gone.has(candidate.slug) && isForConceptPage(candidate);
  const goes = entries.filter(({ fileId, candidate }) => {
    const { id, sources, reviewMode } = candidate;
    const onlyFromIt = sources.length > 0 && sources.every((name) => name === sourceFile);
    return reviewMode !== "imported" && (onlyFromIt || forGonePage(candidate)) && fileId === id;
  });
  const stays = entries.filter((entry) => !goes.includes(entry)
    && (forGonePage(entry.candidate) || entry.candidate.sources.includes(sourceFile) || stillNames(entry.candidate.body, sourceFile, gone)));
  return { goes, stays: stays.map(({ fileId }) => fileId) };
}
