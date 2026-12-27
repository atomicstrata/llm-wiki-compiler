/**
 * Commander action for `llmwiki query <question>`.
 * Two-step LLM-powered wiki query that first selects relevant pages from the
 * wiki index, then streams an answer grounded in those pages. Optionally saves
 * the response as a new page in wiki/queries/.
 *
 * Step 1 - Page Selection: lives in `query-selection.ts` — ranks pages via the
 * v3 embedding pipeline, falling back (when embeddings are absent/outdated/
 * failing) to an LLM pick over LIVE, surface-eligible, pageId-keyed candidates
 * — never the rendered wiki/index.md.
 *
 * Step 2 - Answer Generation: Loads the selected pages in full and streams
 * a cited answer to the terminal. The result's identity fields (`pageIds`/
 * `refs`/`selectedPages`) are built from the HYDRATED pages — the ones actually
 * rendered into the prompt — so a selected page that failed to hydrate is never
 * reported as grounding; it surfaces as a `page-hydration-dropped` warning.
 *
 * The CLI controller has ONE BODY, {@link queryCommandWith}, over
 * {@link QueryCommandSteps}, none of which takes a project root: the save-option
 * refusal, the missing-index guard (a message and a normal return, never a
 * thrown error or a non-zero exit), then the answer and its presentation.
 */

import path from "path";
import { callClaude } from "../utils/llm.js";
import { compilerModelScope, CompilerOperationError } from "../sdk/compiler-model-scope.js";
import { locationExistsSync } from "../storage/disk-locations.js";
import { safeReadFile, parseFrontmatter } from "../utils/markdown.js";
import { languageDirective } from "../utils/output-language.js";
import * as output from "../utils/output.js";
import { verbose } from "../utils/output.js";
import { INDEX_FILE, CONCEPTS_DIR, QUERIES_DIR } from "../utils/constants.js";
import { slugFromPageId, type PageId } from "../utils/page-id.js";
import type { PageRecordWithId } from "../utils/page-registry.js";
import type { SelectedPages } from "./query-selection.js";
import { timeStage } from "../utils/stage-timing.js";
import { assertQuerySaveOptions } from "./query-publication.js";
export { assertQuerySaveOptions } from "./query-publication.js";
export { assertQueryPageLimit, resolveQueryPageLimit } from "./query-page-limit.js";
import { buildQueryDocument } from "./query-document.js";
import { printAnswerCitationReport } from "./query-citation-report.js";
import { diskQueryAnswerReads, type QueryAnswerReads } from "./query-reads.js";
// Preserve the existing summary helper import for consumers/tests.
export { summarizeAnswer } from "./query-save.js";
import { formatWikilinkList } from "../utils/activity-log.js";
import type { ChunkCitation, QueryResult, QueryWarning, RetrievalDebug } from "../utils/types.js";

/** Directories to search when loading selected pages, in priority order. */
const PAGE_DIRS = [CONCEPTS_DIR, QUERIES_DIR];

/**
 * Load the full content of each selected wiki page.
 * Skips pages that don't exist and warns the user.
 * @param root - Absolute path to the project root directory.
 * @param slugs - Array of page slugs to load from wiki/concepts/.
 * @returns Combined page contents with slug headers for context.
 */
export async function loadSelectedPages(root: string, slugs: string[]): Promise<string> {
  const sections: string[] = [];

  for (const slug of slugs) {
    let content = "";
    for (const dir of PAGE_DIRS) {
      const candidate = await safeReadFile(path.join(root, dir, `${slug}.md`));
      if (!candidate) continue;
      const { meta } = parseFrontmatter(candidate);
      if (meta.orphaned) continue;
      content = candidate;
      break;
    }

    if (!content) {
      output.status("?", output.warn(`Page not found: ${slug}.md — skipping`));
      continue;
    }

    sections.push(`--- Page: ${slug} ---\n${content}`);
  }

  return sections.join("\n\n");
}

/** Base system prompt body. The output-language directive is appended at call time. */
const ANSWER_SYSTEM_PROMPT_BASE =
  "You are a knowledge assistant. Answer the question using ONLY the wiki content provided. " +
  "Cite specific pages using [[Page Title]] wikilinks. " +
  "If the wiki doesn't contain enough information, say so.";

/**
 * Build the answer-generation system prompt, appending the configured
 * output-language directive when present (issue #37).
 */
function buildAnswerSystemPrompt(): string {
  const lang = languageDirective();
  return lang ? `${ANSWER_SYSTEM_PROMPT_BASE} ${lang}` : ANSWER_SYSTEM_PROMPT_BASE;
}

/**
 * Call the LLM with the loaded wiki pages as grounding context. When chunk
 * citations are available, they are attached as a "Most relevant excerpts"
 * section so the model can prioritise the precise paragraphs that drove
 * page selection.
 */
async function callAnswerLLM(
  question: string,
  pagesContent: string,
  chunks: ChunkCitation[],
  onToken?: (text: string) => void,
): Promise<string> {
  const provenance = chunks.length > 0 ? buildChunkProvenance(chunks) : "";
  const userMessage =
    `Question: ${question}\n\nRelevant wiki pages:\n${pagesContent}${provenance}`;
  return callClaude({
    purpose: "query.answer",
    system: buildAnswerSystemPrompt(),
    messages: [{ role: "user", content: userMessage }],
    stream: Boolean(onToken),
    onToken,
  });
}

/** Render the top chunk excerpts as a labelled section appended to the prompt. */
function buildChunkProvenance(chunks: ChunkCitation[]): string {
  const sections = chunks.map(
    (chunk) => `--- ${chunk.pageId} (chunk ${chunk.chunkIndex}) ---\n${chunk.text}`,
  );
  return `\n\nMost relevant excerpts (from chunk-level retrieval):\n${sections.join("\n\n")}`;
}

/** Options for generateAnswer — programmatic-friendly. */
interface GenerateAnswerOptions {
  /**
   * On an embedding error, `fallback` (the default) selects pages without
   * embeddings and reports an `embedding-degraded` warning; `throw` rejects.
   */
  embeddingFailure?: "throw" | "fallback";
  /** Accepted for compatibility: grounding is always the hydrated set. */
  grounding?: "hydrated";
  /** Persist the answer as a wiki query page when set. */
  save?: boolean;
  /**
   * With `save`, stage the answer as a validated review candidate instead of
   * writing `wiki/queries/` directly — the operator applies it via `review
   * approve`, which re-validates citations freshly. Requires `save`.
   */
  review?: boolean;
  /** Per-token callback for streaming. Omit for non-streaming usage. */
  onToken?: (text: string) => void;
  /** Callback fired once page selection completes — lets CLIs print reasoning before streaming. */
  onPageSelection?: (pages: string[], reasoning: string) => void;
  /** Capture chunk-level provenance + scoring detail in the result. */
  debug?: boolean;
  /**
   * Qualified page ids retrieval may draw from (D-GROUNDING-SCOPE). Narrows the store and
   * the fallback candidates BEFORE ranking, so the model only ever sees in-scope pages and
   * `pageIds` never names a page outside it. Empty = nothing may ground. Omitted = whole wiki.
   */
  pageScope?: readonly string[];
  /**
   * Most pages to ground the answer on, an integer from 1 to 50. Omitted =
   * `LLMWIKI_QUERY_PAGE_LIMIT`, else 5.
   */
  pageLimit?: number;
}

/**
 * Run the two-step page-selection + answer-generation pipeline and return
 * a structured QueryResult. This is the programmatic entry point used by
 * the MCP server and any non-CLI consumer.
 *
 * @param root - Absolute path to the project root directory.
 * @param question - The natural language question to answer.
 * @param options - Streaming + save behaviour controls.
 * @returns Answer text, selected slugs, reasoning, and saved slug if applicable.
 */
export async function generateAnswer(
  root: string,
  question: string,
  options: GenerateAnswerOptions = {},
): Promise<QueryResult> {
  return generateAnswerFrom(diskQueryAnswerReads(root), question, options);
}

/**
 * {@link generateAnswer} over {@link QueryAnswerReads}: THE ONE BODY. Nothing
 * here takes a project root. The steps are taken in this order: the index
 * look, selection, hydration, then (with grounding) the answer LLM, the
 * citation report, publication and the activity log.
 */
export async function generateAnswerFrom(
  reads: QueryAnswerReads,
  question: string,
  options: GenerateAnswerOptions = {},
): Promise<QueryResult> {
  // `review` without `save` is rejected by the user-facing query surfaces (the
  // CLI action, `queryCommand`, and the SDK facade's `wiki.query`). This lower-
  // level function is also exported for compatibility, and here `review` alone
  // only selects review-mode grounding; nothing is published unless `save` is set.
  if (!(await reads.indexPresent())) {
    throw new Error("Wiki index not found. Run `llmwiki compile` first.");
  }

  const selection = await timeStage("query.retrieval", () => reads.select(question, Boolean(options.debug), options.pageScope, {
    embeddingFailure: options.embeddingFailure ?? "fallback",
    pageLimit: options.pageLimit,
  }));
  // Human/log surfaces use the QUALIFIED pageId so same-slug pages
  // (`concepts/foo` vs `papers/foo`) are distinguishable; the structured
  // `selectedPages` API field stays bare slugs for back-compat (buildResultFields).
  const pages = selection.refs.map((ref) => ref.pageId);
  verbose(`retrieval: ${selection.refs.length} page(s) selected, ${selection.chunks.length} chunk(s) used`);
  options.onPageSelection?.(pages, selection.reasoning);

  // Hydrate via the qualified-id loader (confined, namespace-correct per pageId):
  // a `papers/foo` ref loads wiki/<papers-dir>/foo.md, never wiki/concepts/foo.md.
  // The live pairs are the grounding identity: only pages the model is shown.
  const hydratedPairs = await reads.hydrate(selection.refs);
  const hydratedIds = new Set(hydratedPairs.map((pair) => pair.pageId));
  const scope = compilerModelScope();
  if (scope?.kind === "query" && selection.refs.some((ref) => !hydratedIds.has(ref.pageId))) {
    scope.refuse(new CompilerOperationError("retrieval_context_incomplete"));
  }
  const pagesContent = renderRefRecords(hydratedPairs);
  verbose(`context pack: ${pagesContent.length} chars`);

  if (!pagesContent) {
    return buildEmptyResult(selection, hydratedPairs);
  }

  // Excerpts are restricted to the reported live parents, so an excerpt whose
  // page fell beyond the ref cap or failed to hydrate never reaches the model.
  const promptChunks = selection.chunks.filter((chunk) => hydratedIds.has(chunk.pageId));
  const answer = await timeStage("query.answer", () => callAnswerLLM(question, pagesContent, promptChunks, options.onToken));
  // Advisory citation report over the canonical saved body: a snapshot for the
  // caller, never permission to publish. Its failure preserves the answer.
  const { document, body } = buildQueryDocument(question, answer, new Date().toISOString());
  const citationFields = await reads.answerCitations(body);
  const publication = await reads.publish({ question, answer, save: Boolean(options.save), review: options.review, document });

  // Preserve the public activity log for ordinary CLI/MCP questions, even when
  // not saved as pages. Explicitly scoped reads and review proposals retain
  // their no-activity-log contract; a saved scoped answer is a write.
  // Log only after generation succeeds, naming only the hydrated grounding.
  const resultFields = buildResultFields(selection, hydratedPairs);
  if (!compilerModelScope() && options.review !== true && (options.save === true || options.pageScope === undefined)) {
    await reads.log(question, resultFields.pageIds.length > 0 ? [`Pages: ${formatWikilinkList(resultFields.pageIds)}`] : []);
  }

  return { answer, ...publication, ...resultFields, ...citationFields };
}

/**
 * Render hydrated ref records into the answer-LLM grounding sections, headed by
 * each page's QUALIFIED `pageId` (so same-slug `concepts/foo` vs `papers/foo`
 * stay distinguishable) and carrying the page title + summary above the body —
 * reconstructed from the parsed record, NOT raw frontmatter (which would leak
 * arbitrary keys). Empty title/summary lines are omitted.
 */
function renderRefRecords(pairs: PageRecordWithId[]): string {
  return pairs.map(renderRefRecord).join("\n\n");
}

/** Render one `{pageId, record}` pair as a qualified-id section with metadata. */
function renderRefRecord({ pageId, record }: PageRecordWithId): string {
  const lines = [`--- Page: ${pageId} ---`];
  if (record.title) lines.push(`# ${record.title}`);
  if (record.summary) lines.push(`> ${record.summary}`);
  lines.push(record.body);
  return lines.join("\n");
}

/** Build the empty-pages result while preserving any debug/chunk context. */
function buildEmptyResult(selection: SelectedPages, hydratedPairs: PageRecordWithId[]): QueryResult {
  return { answer: "", ...buildResultFields(selection, hydratedPairs), answerCitations: { version: 1, citations: [] } };
}

/**
 * The shared identity/diagnostic fields of a {@link QueryResult}. Identity is
 * the hydrated grounding; a selected ref that failed to hydrate is dropped from
 * it and reported as a `page-hydration-dropped` warning instead.
 */
function buildResultFields(
  selection: SelectedPages,
  hydratedPairs: PageRecordWithId[],
): Omit<QueryResult, "answer" | "saved"> {
  const hydratedIds = new Set(hydratedPairs.map((pair) => pair.pageId));
  const refs = selection.refs.filter((ref) => hydratedIds.has(ref.pageId));
  const droppedIds = selection.refs.filter((ref) => !hydratedIds.has(ref.pageId)).map((ref) => ref.pageId);
  return {
    selectedPages: refs.map((ref) => slugFromPageId(ref.pageId)),
    pageIds: refs.map((ref) => ref.pageId),
    refs,
    reasoning: selection.reasoning,
    debug: selection.debug,
    ...warningsField(selection, droppedIds),
  };
}

/**
 * Surface selection warnings plus any hydration drop on the result, OMITTING
 * the key entirely when there is nothing to report (S6).
 */
function warningsField(
  selection: SelectedPages,
  droppedIds: PageId[],
): { warnings?: QueryResult["warnings"] } {
  const warnings: QueryWarning[] = selection.warnings.map((w) => ({ code: w.code, message: w.message }));
  if (droppedIds.length > 0) {
    warnings.push({
      code: "page-hydration-dropped",
      message: `Selected page(s) failed to hydrate and were dropped from grounding: ${droppedIds.join(", ")}.`,
    });
  }
  return warnings.length === 0 ? {} : { warnings };
}

/** The options the `query` command accepts. */
type QueryCommandOptions = { save?: boolean; debug?: boolean; review?: boolean; pageLimit?: number };

/** What `llmwiki query` asks of the project. No member takes a project root. */
export interface QueryCommandSteps {
  /** Whether the compiled wiki index exists; answered synchronously, as the guard always was. */
  indexExists(): boolean;
  /** The answer to `question`, generated over the project. */
  answer(question: string, options: GenerateAnswerOptions): Promise<QueryResult>;
}

/** LOCAL DISK. The incumbent index look and answer pipeline for `root`, each called when asked. */
function diskQueryCommandSteps(root: string): QueryCommandSteps {
  return {
    indexExists: () => locationExistsSync(path.join(root, INDEX_FILE)),
    answer: (question, options) => generateAnswer(root, question, options),
  };
}

/** The answer over its own body and reads, with the caller's index look. Building it does no I/O. */
export function queryCommandStepsOver(reads: QueryAnswerReads, indexExists: () => boolean): QueryCommandSteps {
  return { indexExists, answer: (question, options) => generateAnswerFrom(reads, question, options) };
}

/**
 * Run a two-step LLM-powered query against the knowledge wiki.
 * @param root - Absolute path to the project root directory.
 * @param question - The natural language question to answer.
 * @param options - Command options (e.g. --save to persist the answer).
 */
export default async function queryCommand(
  root: string,
  question: string,
  options: QueryCommandOptions,
): Promise<void> {
  return queryCommandWith(diskQueryCommandSteps(root), question, options);
}

/** {@link queryCommand} over {@link QueryCommandSteps}: THE ONE BODY. */
export async function queryCommandWith(
  steps: QueryCommandSteps,
  question: string,
  options: QueryCommandOptions,
): Promise<void> {
  assertQuerySaveOptions(options);
  if (!steps.indexExists()) {
    output.status("!", output.error("Wiki index not found. Run `llmwiki compile` first."));
    return;
  }

  output.header("Selecting relevant pages");

  const result = await steps.answer(question, {
    save: options.save,
    review: options.review,
    debug: options.debug,
    pageLimit: options.pageLimit,
    onToken: (text) => process.stdout.write(text),
    onPageSelection: (pages, reasoning) => {
      output.status("i", output.dim(`Reasoning: ${reasoning}`));
      output.status("*", output.info(`Selected ${pages.length} page(s): ${pages.join(", ")}`));
      output.header("Generating answer");
    },
  });

  // Newline after streamed answer so subsequent terminal output formats cleanly.
  process.stdout.write("\n");

  printQueryWarnings(result);
  if (result.debug) printDebugSnapshot(result.debug);

  if (!result.answer) {
    output.status("!", output.error("No matching pages found. Try refining your question."));
    return;
  }

  if (result.answerCitations) printAnswerCitationReport(result.answerCitations);

  printPublicationOutcome(result, Boolean(options.save));
}

/**
 * Show the result's warnings, such as an embedding fallback, the page limit or a
 * selected page that was dropped from grounding. SDK and MCP callers receive
 * the same warnings as data.
 */
function printQueryWarnings(result: QueryResult): void {
  for (const warning of result.warnings ?? []) output.status("!", output.warn(warning.message));
}

/** Distinguish a published page, staged proposal, and answer-preserving refusal. */
function printPublicationOutcome(result: QueryResult, saveRequested: boolean): void {
  if (result.publicationRefusal) {
    if (result.publicationRefusal.code !== "profile-disabled") {
      output.status("!", output.error(result.publicationRefusal.message));
      process.exitCode = 1;
    }
  } else if (result.candidateId) {
    output.status("→", output.info(`Staged answer for review: ${result.candidateId}`));
    output.status("→", output.dim(`Inspect with: llmwiki review show ${result.candidateId}`));
  } else if (result.saved) {
    output.status("→", output.dim("Saved. Future queries will use this answer as context."));
  } else if (!saveRequested) {
    output.status("→", output.dim("Tip: use --save to add this answer to your wiki"));
  }
}

/** Render the retrieval debug snapshot to the terminal for human inspection. */
function printDebugSnapshot(debug: RetrievalDebug): void {
  output.header("Retrieval debug");
  output.status(
    "i",
    output.dim(
      `Source: ${debug.usedChunks ? "chunk-level" : "page-level"}; ` +
      `reranked: ${debug.reranked ? "yes" : "no"}`,
    ),
  );
  for (const page of debug.pages) {
    output.status("•", `${page.pageId} (best chunk score ${page.score.toFixed(3)})`);
  }
  for (const chunk of debug.chunks) {
    const preview = chunk.text.slice(0, DEBUG_CHUNK_PREVIEW_CHARS).replace(/\s+/g, " ").trim();
    output.status(
      "·",
      output.dim(`${chunk.pageId}#${chunk.chunkIndex} score=${chunk.score.toFixed(3)} :: ${preview}…`),
    );
  }
}

/** Maximum chunk preview length printed in --debug output. */
const DEBUG_CHUNK_PREVIEW_CHARS = 120;
