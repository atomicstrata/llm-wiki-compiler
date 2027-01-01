/**
 * @file src/compiler/section-reading.ts
 * @description Reads one long source in sections: one extraction request each,
 * then one list of concepts, put together without another model call.
 *
 * Sections are read one after another, because each is told the titles found
 * before it. That keeps one topic from getting a page per section, and makes a
 * second attempt send the same requests given the same answers. Sources are
 * still read side by side, under the compile's own concurrency limit.
 */

import { callClaude } from "../utils/llm.js";
import { rejectAnswers } from "../utils/reject-answers.js";
import { slugify } from "../utils/markdown.js";
import * as output from "../utils/output.js";
import type { ExtractedConcept, ProvenanceState, TextSpan } from "../utils/types.js";
import { combineStatements } from "./extraction-merge.js";
import { fitSourceRequest } from "./prompt-fit.js";
import { noPagesLimitEnabled } from "./prompt-modifiers.js";
import type { SourcePart } from "./prompts.js";
import { parseSectionAnswer } from "./re-extraction.js";
import { joinSpans } from "./source-sections.js";

/** A source to read in sections, and what the model is told next to it. */
export interface SectionedSource {
  readonly name: string;
  readonly text: string;
  readonly sections: readonly TextSpan[];
  /** The wiki index. */
  readonly index: string;
  /** Slugs the source had before; a section decides on every one that no earlier section kept. */
  readonly previous: readonly string[];
}

/** How often one section is asked for: a single bad answer should not cost all the others. */
const SECTION_ATTEMPTS = 2;

/** Origins from the one that needs most care to the one that needs least. */
const MOST_CAREFUL_FIRST: readonly ProvenanceState[] = ["ambiguous", "inferred", "merged", "imported", "extracted"];

/**
 * The concepts of a source, each with the sections that named it. A previous
 * slug is gone only when every section withdrew it. `undefined`, so that
 * nothing is learned from half a source, when one section has no usable
 * answer, when no section kept a previous slug that one of them left out, or
 * when the whole source gave no concept in a run that expects one.
 */
export async function readInSections(source: SectionedSource): Promise<ExtractedConcept[] | undefined> {
  const found = new Map<string, ExtractedConcept>();
  const undecided = new Set<string>();
  const used: string[] = [];
  for (const [position, span] of source.sections.entries()) {
    // What an earlier section kept stays, so a later one need not decide on it.
    const asked = source.previous.filter((slug) => !found.has(slug));
    const part = { number: position + 1, count: source.sections.length, found: [...found.values()].map(({ concept }) => concept) };
    const answer = await readSection(source, span, asked, part);
    if (!answer) return undefined;
    used.push(...answer.answerIds);
    for (const concept of answer.concepts) addConcept(found, concept, span);
    for (const slug of answer.undecided) undecided.add(slug);
  }
  const open = [...undecided].filter((slug) => !found.has(slug));
  const isEmpty = found.size === 0 && !noPagesLimitEnabled();
  // Each answer can be used by itself, so a new one for any section may settle it.
  if (open.length > 0 || isEmpty) rejectAnswers(used, "unusable_concepts");
  if (open.length > 0) return warnUnusable(source.name, `no part kept these pages, and at least one did not say so: ${open.join(", ")}`);
  return isEmpty ? undefined : [...found.values()];
}

/** What the model says about one section, or `undefined` when none of its answers can be used. */
async function readSection({ name, text, index }: SectionedSource, span: TextSpan, asked: readonly string[], part: SourcePart) {
  output.status("*", output.dim(`  ${name}: part ${part.number} of ${part.count}`));
  const tried: string[] = [];
  for (let attempt = 1; attempt <= SECTION_ATTEMPTS; attempt += 1) {
    const answerIds: string[] = [];
    const raw = await callClaude({ ...fitSourceRequest(name, text.slice(span.start, span.end), index, asked, part), attempt, answerIds });
    const answer = parseSectionAnswer(raw, asked);
    if (answer) return { ...answer, answerIds };
    tried.push(...answerIds);
  }
  rejectAnswers(tried, "unusable_concepts");
  return warnUnusable(name, `part ${part.number} of ${part.count} got no usable answer. If answers are cut off, raise LLMWIKI_MAX_TOKENS or choose smaller sections`);
}

/** Say why nothing is saved for the source called `name`. */
function warnUnusable(name: string, reason: string): undefined {
  output.status("!", output.warn(`${name}: ${reason}.`));
  return undefined;
}

/** Add what one section says about a concept to what earlier ones said. */
function addConcept(found: Map<string, ExtractedConcept>, concept: ExtractedConcept, span: TextSpan): void {
  const slug = slugify(concept.concept);
  const known = found.get(slug);
  found.set(slug, known
    ? { ...combineSections(known, concept), spans: joinSpans([...known.spans ?? [], span]) }
    : { ...concept, spans: [span] });
}

/**
 * What two sections of one source say about a concept. They are not two
 * sources, so nothing here makes it `merged`: the more careful origin stays.
 */
function combineSections(known: ExtractedConcept, incoming: ExtractedConcept): ExtractedConcept {
  const tags = [...new Set([...known.tags ?? [], ...incoming.tags ?? []])];
  return {
    ...combineStatements(known, incoming),
    tags: tags.length > 0 ? tags : undefined,
    provenanceState: MOST_CAREFUL_FIRST.find((state) => state === known.provenanceState || state === incoming.provenanceState),
  };
}
