/**
 * Reusable extraction metadata for unchanged shared-page contributors.
 *
 * A snapshot is not a prompt-response cache: index growth alone deliberately
 * does not invalidate established concept assignments. New/changed sources
 * still extract against the current index. Snapshots enter state only with
 * fully published ownership and share the compile draft's atomic commit.
 * Missing, incompatible, or malformed snapshots fall back to fresh extraction.
 */
import { createHash } from "node:crypto";
import { slugify } from "../utils/markdown.js";
import { requireOnUse } from "../utils/require-on-use.js";
import { extractionProviderIdentity } from "../utils/extraction-provider.js";
import type { ExtractedConcept, SourceState, SourceChange, WikiState } from "../utils/types.js";
import type { ExtractionResult } from "./deps.js";
import { activeConceptExtractionTool, buildExtractionPrompt, PROMPT_VERSION } from "./prompts.js";
import { dedicatedAnswerLine } from "./extraction-output.js";
import { activeReExtractionTool } from "./re-extraction.js";
import { plainConceptTitle } from "./concept-title.js";
import { spansFit } from "./source-sections.js";
import { noPagesLimitEnabled } from "./prompt-modifiers.js";
import { compilerModelScope } from "../sdk/compiler-model-scope.js";

/** Build the snapshot schema; see `snapshotSchema` for why zod is loaded here. */
function buildSnapshotSchema() {
  const { z } = requireOnUse<typeof import("zod")>("zod");
  const conceptSchema = z.object({
    concept: z.string().min(1), summary: z.string(), is_new: z.boolean(),
    tags: z.array(z.string()).optional(), confidence: z.number().min(0).max(1).optional(),
    provenanceState: z.enum(["extracted", "merged", "inferred", "ambiguous", "imported"]).optional(),
    contradictedBy: z.array(z.object({ slug: z.string(), reason: z.string().optional() }).strict()).optional(),
    promptModifiers: z.array(z.string()).optional(),
    spans: z.array(z.object({ start: z.number().int(), end: z.number().int() }).strict()).optional(),
  }).strict();
  return z.object({
    fingerprint: z.string(), sourceHash: z.string(), concepts: z.array(conceptSchema),
  }).strict();
}

let cachedSnapshotSchema: ReturnType<typeof buildSnapshotSchema> | undefined;

/**
 * The snapshot schema, built on the first reuse check. Only a compile reads
 * snapshots, and the check is synchronous, so zod is loaded here rather than
 * with a static import that every command would pay for.
 */
function snapshotSchema(): ReturnType<typeof buildSnapshotSchema> {
  cachedSnapshotSchema ??= buildSnapshotSchema();
  return cachedSnapshotSchema;
}

/** Hash the bytes actually supplied to extraction, not a later disk read. */
export function extractionSourceHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Bind reuse to the extraction contract, language/policy, provider and model. */
export function extractionFingerprint(): string {
  const host = compilerModelScope()?.models.extraction;
  // The reassessment line holds the discovery line, so a change to either counts.
  const answerLine = dedicatedAnswerLine(activeReExtractionTool());
  return extractionSourceHash(JSON.stringify([
    PROMPT_VERSION, ...(host ? [host.provider, host.model] : extractionProviderIdentity()),
    buildExtractionPrompt("", "", [], undefined, answerLine), activeConceptExtractionTool(),
  ]));
}

/** Build the optional snapshot that is committed alongside live source state. */
export function snapshotExtraction(content: string, concepts: ExtractedConcept[]): NonNullable<SourceState["extraction"]> {
  return { fingerprint: extractionFingerprint(), sourceHash: extractionSourceHash(content), concepts };
}

/** Do not persist held or rejected assignments as reusable published metadata. */
export function withExtractionSnapshot(entry: SourceState, result: ExtractionResult, written: string[] = []): SourceState {
  const live = new Set(written);
  if (!result.concepts.every((concept) => live.has(slugify(concept.concept)))) return entry;
  return { ...entry, extraction: snapshotExtraction(result.sourceContent, result.concepts) };
}

/**
 * Whether a run that removes or rebuilds pages may use this source's saved
 * extraction: it is well formed and records no contradiction. A contradiction's
 * reason may repeat what the removed source said, and which pages go is not
 * settled before extraction ends, so any contradiction means extracting again.
 */
export function reusableInRebuild(entry: SourceState | undefined): boolean {
  const parsed = snapshotSchema().safeParse(entry?.extraction);
  return parsed.success && parsed.data.concepts.every((concept) => !concept.contradictedBy?.length);
}

/** Whether a run removes or rebuilds pages: a source was deleted, or pages wait for a retry. */
export function rebuildsPages(state: WikiState, detected: SourceChange[]): boolean {
  return Boolean(state.frozenSlugs?.length) || detected.some((change) => change.status === "deleted");
}

/** A character of a script written without spaces: there, each character counts as a word. */
const UNSPACED = String.raw`[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]`;

/** A letter, accent or digit of any other script. */
const LETTER = String.raw`(?!${UNSPACED})[\p{L}\p{M}\p{N}]`;

/** A word with the signs that belong to its name (`C++`, `C#`, `C--`), or one other mark that is not a separator. */
const WORD_OR_MARK = new RegExp(
  String.raw`${UNSPACED}|(?:${LETTER})+(?:[+#♯]+|--(?!${LETTER}))?|[^\s_\p{L}\p{M}\p{N}-]`, "gu");

/** Lower-case words and marks with one space around each, so that the tag `machine-learning` equals "Machine learning". */
const spaced = (text: string): string => ` ${(text.normalize("NFKC").toLowerCase().match(WORD_OR_MARK) ?? []).join(" ")} `;

/** Whether `source` (see {@link spaced}) has the whole of `tag`. */
const holdsTag = (source: string, tag: string): boolean => /[\p{L}\p{N}]/u.test(tag) && source.includes(spaced(tag));

/**
 * Saved concepts without the text the model wrote for them. Extraction sees the
 * wiki index, so that text may repeat what a source removed since then said.
 * What stays is which concepts the source has and how sure it was, plus the
 * tags whose words are in the source itself. The page gets its summary from its
 * own new body.
 */
export function withoutSavedText(concepts: ExtractedConcept[], sourceContent: string): ExtractedConcept[] {
  const source = spaced(sourceContent);
  return concepts.map(({ tags, ...concept }) => {
    const own = tags?.filter((tag) => holdsTag(source, tag));
    return { ...concept, summary: "", ...(own?.length ? { tags: own } : {}) };
  });
}

/** A source's entry whose saved extraction holds `concepts` instead, so the text left out cannot return in a later compile. */
export function withSavedConcepts(entry: SourceState, concepts: ExtractedConcept[]): SourceState {
  return entry.extraction ? { ...entry, extraction: { ...entry.extraction, concepts } } : entry;
}

/**
 * The unchanged sources whose saved extraction this run may use. Reviewed runs
 * and sources the run was asked to extract again use none; a run that removes
 * or rebuilds pages uses those {@link reusableInRebuild} allows.
 */
export function reusableSourceFiles(
  state: WikiState, scoped: SourceChange[], detected: SourceChange[], review: boolean,
): Set<string> {
  if (review) return new Set();
  const requested = new Set(scoped.filter((change) => change.status !== "unchanged").map((change) => change.file));
  const rebuilds = rebuildsPages(state, detected);
  return new Set(detected
    .filter((change) => change.status === "unchanged" && !requested.has(change.file))
    .filter((change) => !rebuilds || reusableInRebuild(state.sources[change.file]))
    .map((change) => change.file));
}

/** Return validated metadata only when bytes, contract and live ownership match. */
export function reusableExtraction(entry: SourceState | undefined, content: string): ExtractedConcept[] | undefined {
  const parsed = snapshotSchema().safeParse(entry?.extraction);
  if (!parsed.success || !entry) return undefined;
  const snapshot = parsed.data;
  // Re-extract legacy markup instead of reusing its already-corrupted identity.
  if (snapshot.concepts.some(({ concept }) => plainConceptTitle(concept) !== concept)) return undefined;
  if (!noPagesLimitEnabled() && snapshot.concepts.length === 0) return undefined;
  if (snapshot.fingerprint !== extractionFingerprint()) return undefined;
  if (snapshot.sourceHash !== entry.hash || snapshot.sourceHash !== extractionSourceHash(content)) return undefined;
  // The hash covers the source, not where the record says each concept is in it.
  if (snapshot.concepts.some(({ spans }) => spans && !spansFit(content, spans))) return undefined;
  const slugs = new Set(snapshot.concepts.map((concept) => slugify(concept.concept)));
  if (slugs.size !== new Set(entry.concepts).size || entry.concepts.some((slug) => !slugs.has(slug))) return undefined;
  // Newness belongs to the current run, not the original extraction. Reused
  // assignments already have live ownership and must not inflate newConcepts.
  return snapshot.concepts.map((concept) => ({ ...concept, is_new: false }));
}
