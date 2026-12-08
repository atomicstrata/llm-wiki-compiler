/**
 * Shared types for the wiki-vs-RAG evidence-survival benchmark.
 *
 * The benchmark asks, per case and per arm, where the evidence needed to
 * answer a question was lost: when the wiki was compiled, when context was
 * selected and budgeted, or when the answer was produced. Every stage is a
 * four-valued {@link Stage} so an unmeasured or inapplicable stage is explicit
 * and is excluded from that stage's denominator instead of being scored.
 *
 * Input files are versioned with `schemaVersion: 1`. The benchmark file holds
 * cases (question, gold answer, exact expected evidence text and its source
 * location); the answers file holds per-arm answer grades, each tagged with
 * where the grade came from (`authored` by a person vs. an independent
 * `judge`) so the two are never blended into one number.
 */

/** The comparison arms. Wiki arms use the production context pack. */
export const ARMS = ["wiki-only", "wiki-plus-source", "direct-source"] as const;
export type Arm = (typeof ARMS)[number];

/** Source bytes the evidence is expected to come from. Lines are 1-based, inclusive, relative to `sources/`. */
export interface EvidenceLocation {
  file: string;
  start: number;
  end: number;
}

/** One acceptable form of the evidence: exact text plus where it lives in the sources. */
export interface EvidenceVariant {
  text: string;
  locations: EvidenceLocation[];
}

/** Primary evidence plus accepted alternatives; any one variant satisfies the case. */
export interface EvidenceSpec extends EvidenceVariant {
  alternatives?: EvidenceVariant[];
}

export interface BenchmarkCase {
  id: string;
  category: string;
  question: string;
  /** Keyword query handed to retrieval. The production lexical ranker requires every token to appear in a page, so it cannot take a full sentence. */
  query: string;
  answerGold: string;
  /** `null` marks a case with no expected evidence (e.g. unanswerable); retrieval stages become not_applicable. */
  evidence: EvidenceSpec | null;
}

export interface BenchmarkInput {
  schemaVersion: 1;
  name: string;
  cases: BenchmarkCase[];
}

export type AnswerScore = 0 | 0.5 | 1;
/** `authored` grades are written by a person; `judge` grades come from an independent judge run. */
export type AnswerSource = "authored" | "judge";

export interface AnswerRow {
  caseId: string;
  arm: Arm;
  score: AnswerScore;
  source: AnswerSource;
}

export interface AnswersInput {
  schemaVersion: 1;
  receipt: { kind: "authored-fixture" | "live"; model: string | null; rubric: string };
  answers: AnswerRow[];
}

/** A measured stage value. `unknown` = could not be measured; `not_applicable` = the stage does not exist for this arm/case. */
export type Stage = "present" | "absent" | "unknown" | "not_applicable";

export interface ContextBudgetReceipt {
  requestedTokens: number;
  estimatedTokens: number;
  truncated: boolean;
  trimmedSections: string[];
}

/** Where the exact evidence was found. `wiki-text` = verbatim in a pack text field; `source-window` = cited file + overlapping lines + matching bytes. */
export type DeliveryVia = "wiki-text" | "source-window" | "cited-span";

export type Outcome = "compile_miss" | "selection_miss" | "answer_miss" | "success" | "unresolved";

export interface CaseArmResult {
  caseId: string;
  arm: Arm;
  category: string;
  compile: Stage;
  compileVia: DeliveryVia | null;
  delivered: Stage;
  deliveredVia: DeliveryVia | null;
  answerScore: AnswerScore | null;
  answerSource: AnswerSource | null;
  outcome: Outcome;
  /** Why the outcome is `unresolved`, otherwise null. */
  unresolvedReason: string | null;
  budget: ContextBudgetReceipt;
}

/** Text carriers and source windows that made it into the final context for one arm. */
export interface DeliveredContext {
  texts: string[];
  windows: Array<{ file: string; start: number; end: number; text: string }>;
  budget: ContextBudgetReceipt;
}
