/**
 * Per-case classification and per-arm aggregation.
 *
 * Failure modes are kept distinct: `compile_miss` (the wiki never held the
 * evidence), `selection_miss` (it was held but did not reach the final
 * context), `answer_miss` (evidence was in context, answer still scored below
 * 1) and `success`. `unresolved` is used when a needed measurement is unknown.
 * Unknown and not_applicable values are counted separately and excluded from
 * each metric's denominator; they are never scored as zero. Answer grades are
 * Memrank's deterministic grades of recorded authored synthetic answers; no
 * independent model judge is involved.
 */
import { measureCompile, measureDelivery, evidenceVariants } from "./evidence.js";
import type { Corpus } from "./evidence.js";
import type {
  AnswerGrade, Arm, BenchmarkCase, CaseArmResult, DeliveredContext, DeliveryVia, EvidenceVariant, Outcome, Stage,
} from "./types.js";

/** True when at least one expected source file exists, so a miss is a real miss rather than an unverifiable case. */
function isLocatable(corpus: Corpus, variants: EvidenceVariant[]): boolean {
  return variants.some((v) => v.locations.some((loc) => corpus.sources.has(loc.file)));
}

interface Classification { outcome: Outcome; unresolvedReason: string | null }

/** Decide the outcome from the stage measurements, first lost stage wins. */
function classify(compile: Stage, delivered: Stage, score: number | null): Classification {
  if (compile === "absent") return { outcome: "compile_miss", unresolvedReason: null };
  if (delivered === "unknown") return { outcome: "unresolved", unresolvedReason: "evidence not locatable in corpus" };
  if (delivered === "absent") {
    return compile === "unknown"
      ? { outcome: "unresolved", unresolvedReason: "compile visibility unknown and evidence not delivered" }
      : { outcome: "selection_miss", unresolvedReason: null };
  }
  if (score === null) return { outcome: "unresolved", unresolvedReason: "answer grade missing" };
  return { outcome: score === 1 ? "success" : "answer_miss", unresolvedReason: null };
}

/** Build one case/arm row from the corpus, the arm's final context and the recorded answer grade. */
export function scoreCaseArm(
  testCase: BenchmarkCase, arm: Arm, corpus: Corpus, context: DeliveredContext, answer: AnswerGrade | null,
): CaseArmResult {
  const variants = evidenceVariants(testCase);
  const hasEvidence = variants.length > 0;
  const compile = !hasEvidence || arm === "direct-source" || arm === "whole-document"
    ? { stage: "not_applicable" as Stage, via: null }
    : measureCompile(corpus, variants);
  const delivery = hasEvidence ? measureDelivery(context, variants) : { stage: "not_applicable" as Stage, via: null };
  if (arm === "direct-source" && delivery.stage === "absent" && !isLocatable(corpus, variants)) delivery.stage = "unknown";
  const score = answer?.score ?? null;
  return {
    caseId: testCase.id, arm, category: testCase.category,
    compile: compile.stage, compileVia: compile.via,
    delivered: delivery.stage, deliveredVia: delivery.via,
    answer,
    ...classify(compile.stage, delivery.stage, score), budget: context.budget,
  };
}

interface WitnessCounts { located: number; textOnly: number }

interface Rate { numerator: number; denominator: number; rate: number | null }
interface AnswerSummary { graded: number; mean: number | null }

export interface ArmSummary {
  arm: Arm;
  cases: number;
  compileVisible: Rate;
  contextDelivered: Rate;
  answers: AnswerSummary;
  /** Counts of values excluded from the metrics above, by reason. */
  excluded: { compileUnknown: number; compileNotApplicable: number; deliveryNotApplicable: number; deliveryUnknown: number; answerMissing: number };
  outcomes: Record<Outcome, number>;
  /**
   * How present evidence was witnessed. `located` = bytes inside the expected
   * lines (source window or cited span); `textOnly` = verbatim wiki text with
   * no location check, a weaker witness.
   */
  evidenceStrength: { compile: WitnessCounts; delivered: WitnessCounts };
  /** Largest context estimate across the arm's cases, to compare against the requested budget. */
  maxEstimatedTokens: number;
}

function rate(numerator: number, denominator: number): Rate {
  return { numerator, denominator, rate: denominator === 0 ? null : numerator / denominator };
}

function answerSummary(rows: CaseArmResult[]): AnswerSummary {
  const scores = rows.flatMap((r) => (r.answer ? [r.answer.score] : []));
  const total = scores.reduce((sum, s) => sum + s, 0);
  return { graded: scores.length, mean: scores.length === 0 ? null : total / scores.length };
}

function witnessCounts(pairs: Array<[Stage, DeliveryVia | null]>): WitnessCounts {
  const present = pairs.filter(([stage]) => stage === "present");
  return { located: present.filter(([, via]) => via !== "wiki-text").length, textOnly: present.filter(([, via]) => via === "wiki-text").length };
}

/** Aggregate one arm's rows. Only measured (present/absent) stage values enter a denominator. */
export function summarizeArm(arm: Arm, rows: CaseArmResult[]): ArmSummary {
  const measured = (stage: Stage) => stage === "present" || stage === "absent";
  const compileRows = rows.filter((r) => measured(r.compile));
  const deliveryRows = rows.filter((r) => measured(r.delivered));
  const outcomes: Record<Outcome, number> = { compile_miss: 0, selection_miss: 0, answer_miss: 0, success: 0, unresolved: 0 };
  for (const row of rows) outcomes[row.outcome] += 1;
  return {
    arm, cases: rows.length,
    compileVisible: rate(compileRows.filter((r) => r.compile === "present").length, compileRows.length),
    contextDelivered: rate(deliveryRows.filter((r) => r.delivered === "present").length, deliveryRows.length),
    answers: answerSummary(rows),
    excluded: {
      compileUnknown: rows.filter((r) => r.compile === "unknown").length,
      compileNotApplicable: rows.filter((r) => r.compile === "not_applicable").length,
      deliveryNotApplicable: rows.filter((r) => r.delivered === "not_applicable").length,
      deliveryUnknown: rows.filter((r) => r.delivered === "unknown").length,
      answerMissing: rows.filter((r) => r.answer === null).length,
    },
    outcomes,
    evidenceStrength: { compile: witnessCounts(rows.map((r) => [r.compile, r.compileVia])), delivered: witnessCounts(rows.map((r) => [r.delivered, r.deliveredVia])) },
    maxEstimatedTokens: Math.max(0, ...rows.map((r) => r.budget.estimatedTokens)),
  };
}
