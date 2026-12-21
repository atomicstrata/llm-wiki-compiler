#!/usr/bin/env bun
/**
 * Offline evidence-survival benchmark runner.
 *
 *   MEMRANK_PYTHON=<python with memrank==0.6.3> bun scripts/evidence-benchmark/run.ts
 *     [--dir <fixture>] [--budget <tokens>] [--arms a,b] [--json] [--no-memrank]
 *
 * A fixture directory holds `benchmark.json`, `answers.json`, a compiled
 * `wiki/` snapshot and its `sources/`. Collection is local TypeScript over the real
 * context pack; answers are evaluated and graded by Memrank offline through
 * `memrank_bridge.py`. No model, network, hosted or embedding calls are made. See README.md for score semantics and limitations.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildArmContext, DIRECT_WINDOW_LINES, loadCorpus } from "./arms.js";
import { gradeWithMemrank } from "./memrank-bridge.js";
import type { BridgeRow, MemrankReceipt } from "./memrank-bridge.js";
import type { Corpus } from "./evidence.js";
import { scoreCaseArm, summarizeArm } from "./score.js";
import type { ArmSummary } from "./score.js";
import { formatReport } from "./report.js";
import { ALL_ARMS, ARMS } from "./types.js";
import type { AnswersInput, Arm, BenchmarkInput, CaseArmResult, DeliveredContext } from "./types.js";
import { checkGoldSpans, validateAnswers, validateBenchmark } from "./validate.js";

export const DEFAULT_FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "synthetic-v1");
export const DEFAULT_BUDGET_TOKENS = 2000;

export interface RunOptions {
  dir: string;
  budget: number;
  arms: Arm[];
  /** Interpreter with `memrank==0.6.3` installed, or null to skip grading (every answer is then unknown). */
  python: string | null;
  command?: string;
  /**
   * Live runs score exactly what the model was shown: pass the contexts captured
   * at call time (keyed `${arm}|${caseId}`), the corpus read before the first call,
   * and the in-memory inputs, so nothing is re-read from a directory that may have
   * changed since. Omitted, the runner builds and reads everything itself.
   */
  captured?: { contexts: Map<string, DeliveredContext>; corpus: Corpus; benchmark: unknown; answers: unknown };
}

export interface BenchmarkReport {
  receipt: {
    schemaVersion: 1; benchmark: string; corpusDigest: string; inputsDigest: string; budgetTokens: number;
    retrieval: string; directSourceWindowLines: number; answers: AnswersInput["receipt"];
    command: string | null; memrank: MemrankReceipt | null;
  };
  summaries: ArmSummary[];
  results: CaseArmResult[];
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf-8"));
}

function digestCorpus(corpus: Awaited<ReturnType<typeof loadCorpus>>): string {
  const hash = createHash("sha256");
  const entries = [...corpus.wikiPages.map((p) => [p.path, p.content]), ...[...corpus.sources].map(([f, c]) => [`sources/${f}`, c])];
  for (const [file, content] of entries.sort((a, b) => a[0].localeCompare(b[0]))) hash.update(`${file}\0${content}\0`);
  return hash.digest("hex");
}

/** Identity of the cases (questions, gold, evidence) and the raw recorded answers, apart from the corpus. */
function digestInputs(benchmark: BenchmarkInput, answers: AnswersInput): string {
  return createHash("sha256").update(JSON.stringify({ cases: benchmark.cases, answers: answers.answers })).digest("hex");
}

/** Collect each arm's real final context for every case, before any answer is graded. */
async function collectContexts(options: RunOptions, benchmark: BenchmarkInput, corpus: Corpus) {
  const contexts = new Map<string, DeliveredContext>();
  for (const arm of options.arms) {
    for (const testCase of benchmark.cases) {
      contexts.set(`${arm}|${testCase.id}`, await buildArmContext(arm, options.dir, corpus, testCase.query, options.budget));
    }
  }
  return contexts;
}

/** A captured run must hold a context for every selected arm and case; a gap is an error, never a silent rebuild. */
function requireCaptured(contexts: Map<string, DeliveredContext>, arms: Arm[], benchmark: BenchmarkInput): Map<string, DeliveredContext> {
  const missing = arms.flatMap((arm) => benchmark.cases.map((c) => `${arm}|${c.id}`)).filter((key) => !contexts.has(key));
  if (missing.length > 0) throw new Error(`captured contexts missing for: ${missing.slice(0, 5).join(", ")}`);
  return contexts;
}

/** Rows handed to Memrank: the frozen gold and the recorded answer (null when none was recorded). */
function bridgeRows(options: RunOptions, benchmark: BenchmarkInput, answers: AnswersInput): Partial<Record<Arm, BridgeRow[]>> {
  const rows: Partial<Record<Arm, BridgeRow[]>> = {};
  for (const arm of options.arms) {
    rows[arm] = benchmark.cases.map((c) => ({
      caseId: c.id, question: c.question, gold: c.answerGold, rubric: c.answerRubric,
      answer: answers.answers.find((a) => a.caseId === c.id && a.arm === arm)?.answer ?? null,
    }));
  }
  return rows;
}

/** Run every selected arm over every case and return rows, per-arm summaries and a receipt. */
export async function runBenchmark(options: RunOptions): Promise<BenchmarkReport> {
  const { captured } = options;
  const benchmark: BenchmarkInput = validateBenchmark(captured?.benchmark ?? await readJson(path.join(options.dir, "benchmark.json")));
  const answers = validateAnswers(captured?.answers ?? await readJson(path.join(options.dir, "answers.json")));
  const caseIds = new Set(benchmark.cases.map((c) => c.id));
  const stray = answers.answers.filter((a) => !caseIds.has(a.caseId));
  if (stray.length > 0) throw new Error(`answers reference unknown case(s): ${stray.map((a) => a.caseId).join(", ")}`);
  const corpus = captured?.corpus ?? await loadCorpus(options.dir);
  checkGoldSpans(benchmark, corpus.sources);
  const contexts = captured ? requireCaptured(captured.contexts, options.arms, benchmark) : await collectContexts(options, benchmark, corpus);
  const graded = options.python ? await gradeWithMemrank(options.python, bridgeRows(options, benchmark, answers)) : null;
  const results = options.arms.flatMap((arm) => benchmark.cases.map((testCase) =>
    scoreCaseArm(testCase, arm, corpus, contexts.get(`${arm}|${testCase.id}`)!, graded?.grades[arm]?.[testCase.id] ?? null)));
  return {
    receipt: {
      schemaVersion: 1, benchmark: benchmark.name, corpusDigest: digestCorpus(corpus), inputsDigest: digestInputs(benchmark, answers), budgetTokens: options.budget,
      retrieval: "deterministic lexical; embeddings off; retrieval makes no model calls", directSourceWindowLines: DIRECT_WINDOW_LINES,
      answers: answers.receipt, command: options.command ?? null, memrank: graded?.receipt ?? null,
    },
    summaries: options.arms.map((arm) => summarizeArm(arm, results.filter((r) => r.arm === arm))),
    results,
  };
}

function flagValue(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
}

function parseArms(argv: string[]): Arm[] {
  const arms = (flagValue(argv, "--arms")?.split(",") ?? [...ARMS]) as Arm[];
  const unknown = arms.filter((a) => !(ALL_ARMS as readonly string[]).includes(a));
  if (unknown.length > 0) throw new Error(`Unknown arm(s): ${unknown.join(", ")}`);
  return arms;
}

function parseBudget(argv: string[]): number {
  const budget = Number(flagValue(argv, "--budget") ?? DEFAULT_BUDGET_TOKENS);
  if (!Number.isInteger(budget) || budget <= 0) throw new Error("--budget must be a positive integer");
  return budget;
}

/** The interpreter that has memrank installed; grading is never silently skipped. */
function parsePython(argv: string[]): string | null {
  if (argv.includes("--no-memrank")) return null;
  const python = flagValue(argv, "--python") ?? process.env.MEMRANK_PYTHON;
  if (!python) throw new Error("Set MEMRANK_PYTHON (or --python) to an interpreter with memrank==0.6.3, or pass --no-memrank to leave every answer unknown");
  return python;
}

function parseArgs(argv: string[]): { options: RunOptions; json: boolean } {
  const dir = path.resolve(flagValue(argv, "--dir") ?? DEFAULT_FIXTURE);
  const command = `bun scripts/evidence-benchmark/run.ts ${argv.join(" ")}`.trim();
  return { options: { dir, budget: parseBudget(argv), arms: parseArms(argv), python: parsePython(argv), command }, json: argv.includes("--json") };
}

if (import.meta.main) {
  const { options, json } = parseArgs(process.argv.slice(2));
  const report = await runBenchmark(options);
  console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
}
