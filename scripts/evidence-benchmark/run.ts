#!/usr/bin/env bun
/**
 * Offline evidence-survival benchmark runner.
 *
 *   bun scripts/evidence-benchmark/run.ts [--dir <fixture>] [--budget <tokens>] [--arms a,b] [--json]
 *
 * A fixture directory holds `benchmark.json`, `answers.json`, a compiled
 * `wiki/` snapshot and its `sources/`. No model, network or embedding calls
 * are made. See README.md for score semantics and limitations.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildArmContext, DIRECT_WINDOW_LINES, loadCorpus } from "./arms.js";
import { scoreCaseArm, summarizeArm } from "./score.js";
import type { ArmSummary } from "./score.js";
import { formatReport } from "./report.js";
import { ARMS } from "./types.js";
import type { AnswersInput, Arm, BenchmarkInput, CaseArmResult } from "./types.js";
import { validateAnswers, validateBenchmark } from "./validate.js";

export const DEFAULT_FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "synthetic-v1");
export const DEFAULT_BUDGET_TOKENS = 2000;

export interface RunOptions { dir: string; budget: number; arms: Arm[] }

export interface BenchmarkReport {
  receipt: {
    schemaVersion: 1; benchmark: string; corpusDigest: string; budgetTokens: number;
    retrieval: string; directSourceWindowLines: number; answers: AnswersInput["receipt"];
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

/** Run every selected arm over every case and return rows, per-arm summaries and a receipt. */
export async function runBenchmark(options: RunOptions): Promise<BenchmarkReport> {
  const benchmark: BenchmarkInput = validateBenchmark(await readJson(path.join(options.dir, "benchmark.json")));
  const answers = validateAnswers(await readJson(path.join(options.dir, "answers.json")));
  const caseIds = new Set(benchmark.cases.map((c) => c.id));
  const stray = answers.answers.filter((a) => !caseIds.has(a.caseId));
  if (stray.length > 0) throw new Error(`answers reference unknown case(s): ${stray.map((a) => a.caseId).join(", ")}`);
  const corpus = await loadCorpus(options.dir);
  const results: CaseArmResult[] = [];
  for (const arm of options.arms) {
    for (const testCase of benchmark.cases) {
      const context = await buildArmContext(arm, options.dir, corpus, testCase.query, options.budget);
      const answer = answers.answers.find((a) => a.caseId === testCase.id && a.arm === arm);
      results.push(scoreCaseArm(testCase, arm, corpus, context, answer));
    }
  }
  return {
    receipt: {
      schemaVersion: 1, benchmark: benchmark.name, corpusDigest: digestCorpus(corpus), budgetTokens: options.budget,
      retrieval: "deterministic lexical; embeddings off; no model calls", directSourceWindowLines: DIRECT_WINDOW_LINES,
      answers: answers.receipt,
    },
    summaries: options.arms.map((arm) => summarizeArm(arm, results.filter((r) => r.arm === arm))),
    results,
  };
}

function parseArgs(argv: string[]): { options: RunOptions; json: boolean } {
  const read = (flag: string) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
  const arms = (read("--arms")?.split(",") ?? [...ARMS]) as Arm[];
  const unknown = arms.filter((a) => !(ARMS as readonly string[]).includes(a));
  if (unknown.length > 0) throw new Error(`Unknown arm(s): ${unknown.join(", ")}`);
  const budget = Number(read("--budget") ?? DEFAULT_BUDGET_TOKENS);
  if (!Number.isInteger(budget) || budget <= 0) throw new Error("--budget must be a positive integer");
  return { options: { dir: path.resolve(read("--dir") ?? DEFAULT_FIXTURE), budget, arms }, json: argv.includes("--json") };
}

if (import.meta.main) {
  const { options, json } = parseArgs(process.argv.slice(2));
  const report = await runBenchmark(options);
  console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
}
