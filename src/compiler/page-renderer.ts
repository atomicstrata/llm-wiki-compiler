/**
 * Wiki page rendering for the llmwiki compile pipeline.
 *
 * Encapsulates the single-page generation step: gather related pages, call
 * the LLM, build frontmatter, and produce the final markdown blob. Splitting
 * this away from the orchestrator (`compiler/index.ts`) keeps the orchestrator
 * focused on phase sequencing and lets the review-candidate code path reuse
 * the exact same renderer used for direct writes.
 */

import {
  buildFrontmatter,
  parseFrontmatter,
} from "../utils/markdown.js";
import { asCompileAccess, type CompileAccess, type CompileProject } from "./compile-access.js";
import { callClaude } from "../utils/llm.js";
import { rejectAnswers } from "../utils/reject-answers.js";
import type { SourceSlice } from "./prompt-budget.js";
import { fitPageRequest, type ContextPage } from "./prompt-fit.js";
import { addObsidianMeta } from "./obsidian.js";
import { extractedPagePromptVersion } from "./extraction-output.js";
import { addModelProvenanceMeta, addProvenanceMeta, reportContradictionWarnings } from "./provenance.js";
import { normalizeCitationsInBody } from "./citation-normalize.js";
import { openingSentence } from "./page-summary.js";
import { pagesFromLinkTargets } from "./link-targets.js";
import { canonicalizeWikilinksByFilename } from "../wiki/canonicalize-wikilinks.js";
import { sha256Text } from "../connectors/hash.js";
import type { TargetPrecondition } from "../review/target-precondition.js";
import * as output from "../utils/output.js";
import type { SchemaConfig } from "../schema/index.js";
import type { ExtractedConcept } from "../utils/types.js";
import { recordTime } from "../utils/record-time.js";

/** Maximum number of existing concept pages to include as cross-reference context. */
export const RELATED_PAGE_CONTEXT_LIMIT = 5;

/** A merged-concept input from the orchestrator (multiple sources merged into one). */
interface RenderableConcept {
  slug: string;
  concept: ExtractedConcept;
  sourceFiles: string[];
  combinedContent: string;
  sourceSlices?: readonly SourceSlice[];
  rebuild?: boolean;
  linkTargets?: readonly string[];
}

/** A rendered page and the live-page observation it was rendered from. */
export interface RenderedPage {
  content: string;
  /** Taken from the SAME snapshot the model prompt used, before the model call; never a later read. */
  target: TargetPrecondition;
}

/**
 * Bind to the snapshot the prompt used. A non-empty snapshot is the page's exact text. An
 * empty snapshot is ambiguous (absent, a genuinely empty file, or a dropped read), so the
 * concept listing taken once, before the model call, decides: a listed name pins the empty text (an
 * escaping or unreadable page then differs at approval and is refused), an unlisted one pins absence.
 */
function observeTarget(slug: string, snapshot: string, listing: readonly string[]): TargetPrecondition {
  if (snapshot !== "") return { expectedTargetHash: sha256Text(snapshot) };
  const listed = listing.includes(`${slug}.md`);
  return listed ? { expectedTargetHash: sha256Text("") } : { expectTargetAbsent: true };
}

/** Render a page and report the live-page observation behind it. See {@link renderMergedPageContent}. */
export async function renderMergedPage(
  project: CompileProject,
  entry: RenderableConcept,
  schema: SchemaConfig,
): Promise<RenderedPage> {
  const access = asCompileAccess(project);
  const existingPage = await access.readConceptPage(
    entry.slug, false /* new page — absence is normal */,
  );
  const listing = await access.listConceptPageFiles();
  const target = observeTarget(entry.slug, existingPage, listing);
  const relatedPages = await loadRelatedPages(access, entry.slug, listing);

  const { request, combinedContent } = fitPageRequest({
    slug: entry.slug,
    concept: entry.concept.concept,
    combinedContent: entry.combinedContent,
    sourceSlices: entry.sourceSlices,
    existingPage: entry.rebuild ? "" : existingPage,
    relatedPages,
    linkTargets: entry.linkTargets,
  });
  const answerIds: string[] = [];
  const rawPageBody = await callClaude({ ...request, answerIds });

  const pageBody = canonicalizeGeneratedLinks(normalizeCitationsInBody(
    rawPageBody,
    entry.sourceFiles,
    combinedContent,
    entry.rebuild === true,
    new Set(entry.sourceSlices?.filter(({ runs }) => runs).map(({ file }) => file)),
  ), entry);
  // An answer can consist of nothing but references that are taken out.
  if (pageBody.trim() === "") rejectAnswers(answerIds, "empty_text");

  const frontmatter = buildMergedFrontmatter(entry, existingPage, schema, pageBody);
  reportContradictionWarnings(entry.concept.concept, entry.concept);
  return { content: `${frontmatter}\n\n${pageBody}\n`, target };
}

/**
 * Render a wiki page (frontmatter + body) for a merged concept by calling
 * the LLM with cross-referencing context from existing concept pages.
 * @param project - The project, as its access seam or a local root directory.
 * @param entry - The merged concept to render.
 * @param schema - Resolved schema config, used to stamp `kind` on frontmatter.
 * @returns Full markdown content (frontmatter + body, trailing newline).
 */
export async function renderMergedPageContent(
  project: CompileProject,
  entry: RenderableConcept,
  schema: SchemaConfig,
): Promise<string> {
  return (await renderMergedPage(project, entry, schema)).content;
}

/**
 * Name each link's page by its filename so Obsidian resolves it, against the
 * pages this compile offered the model: this compile's concepts and the
 * existing concept pages, capped as the prompt's list is. That list is not
 * the full inventory, so a link is rewritten only when its slug equals a
 * listed filename (never by title or alias). A link the list cannot resolve
 * stays as written for the repair pass; an ambiguous one is reported. Pages
 * already on disk are never rewritten here.
 */
function canonicalizeGeneratedLinks(body: string, entry: RenderableConcept): string {
  if (!entry.linkTargets?.length) return body;
  const { markdown, diagnostics } = canonicalizeWikilinksByFilename(body, pagesFromLinkTargets(entry.linkTargets));
  for (const { target, line, reason } of diagnostics) {
    if (reason !== "ambiguous") continue;
    output.status("⚠", output.warn(`${entry.slug}: [[${target}]] (line ${line}) names more than one page; left as written`));
  }
  return markdown;
}

/**
 * Construct the frontmatter block for a merged concept, preserving createdAt
 * and stamping the `kind` field from the schema's default kind. A
 * rebuilt page whose concept has no summary takes its own opening sentence.
 */
function buildMergedFrontmatter(
  entry: RenderableConcept,
  existingPage: string,
  schema: SchemaConfig,
  pageBody: string,
): string {
  const now = recordTime();
  const existing = existingPage ? parseFrontmatter(existingPage) : null;
  const createdAt = (existing?.meta.createdAt && typeof existing.meta.createdAt === "string")
    ? existing.meta.createdAt
    : now;
  const frontmatterFields: Record<string, unknown> = {
    title: entry.concept.concept,
    summary: entry.concept.summary || (entry.rebuild ? openingSentence(pageBody) : ""),
    sources: entry.sourceFiles,
    kind: schema.defaultKind,
    createdAt,
    updatedAt: now,
  };
  addObsidianMeta(frontmatterFields, entry.concept.concept, entry.concept.tags ?? []);
  addProvenanceMeta(frontmatterFields, entry.concept);
  addModelProvenanceMeta(frontmatterFields, extractedPagePromptVersion());
  return buildFrontmatter(frontmatterFields);
}

/**
 * Load related wiki pages to provide cross-referencing context.
 * Returns up to RELATED_PAGE_CONTEXT_LIMIT pages.
 * Each per-file read is confined to `wiki/concepts`: a symlinked entry whose
 * target escapes that dir is dropped (warned, skipped) so its bytes never enter
 * the generation prompt.
 * @param access - The project's access seam.
 * @param excludeSlug - Slug of the current page to exclude.
 * @param files - The concept listing already taken for this render (one enumeration serves target and context).
 * @returns The related pages (none when there are no concept pages).
 */
async function loadRelatedPages(access: CompileAccess, excludeSlug: string, files: readonly string[]): Promise<ContextPage[]> {
  const related = files
    .filter((f) => f.endsWith(".md") && f !== `${excludeSlug}.md`)
    .slice(0, RELATED_PAGE_CONTEXT_LIMIT);

  const pages: ContextPage[] = [];
  for (const f of related) {
    const slug = f.replace(/\.md$/, "");
    const content = await access.readConceptPage(slug);
    if (!content) continue;
    const { meta } = parseFrontmatter(content);
    if (meta.orphaned) continue;
    pages.push({ slug, content });
  }

  return pages;
}
