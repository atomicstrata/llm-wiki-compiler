#!/usr/bin/env bun
/**
 * Live held-out run: generates answers with one pinned model for every arm.
 *
 *   MEMRANK_PYTHON=<python with memrank==0.6.3> OPENAI_BASE_URL=<.../v1> OPENAI_API_KEY=<key> \
 *     bun scripts/evidence-benchmark/live.ts --project <compiled project> --frozen <frozen dir> \
 *       --out <new run dir> [--timeout-ms N] [--whole-document --context-limit-tokens N]
 *
 * The project holds the real compiler output (`wiki/`) and retained `sources/`;
 * it is only read. The frozen directory holds `benchmark.json`, `manifest.json`
 * and `extra-required-spans.json`. Everything the run writes goes to the new
 * `--out` directory, which must not exist. For each arm and case the driver
 * builds the harness's real context once, archives and hashes the exact prompt,
 * asks the model once, journals the record immediately, and keeps the captured
 * context. Scoring then runs the existing harness over those captured contexts,
 * so Memrank grades and the stage measurements describe exactly what the model
 * was shown, even if the project changed since. See README.md for limitations.
 */
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { estimateTokens } from "../../src/context/budget.js";
import { buildArmContext, loadCorpus } from "./arms.js";
import { fillTemplate, renderContext, spanDelivery } from "./live-context.js";
import type { RequiredSpan, SpanDelivery } from "./live-context.js";
import { askModel } from "./live-model.js";
import type { ModelCall } from "./live-model.js";
import { claimOutput, loadFrozen, parseLiveArgs, requireEndpoint, resolveExisting, sha256, validateInputs } from "./live-setup.js";
import type { Frozen, LiveOptions } from "./live-setup.js";
import { runBenchmark } from "./run.js";
import type { AnswerRow, AnswersInput, Arm, BenchmarkCase, DeliveredContext } from "./types.js";

export interface CallRecord {
  caseId: string; arm: Arm; promptSha256: string; contextSha256: string; contextTokensEstimated: number;
  retrievalMs: number; extraSpans: SpanDelivery; call: ModelCall;
}

interface Run { options: LiveOptions; frozen: Frozen; corpus: Awaited<ReturnType<typeof loadCorpus>>; contexts: Map<string, DeliveredContext> }

const CAPPED_ARMS: Arm[] = ["wiki-only", "wiki-plus-source", "direct-source"];

/** The full text sent to the model, as archived: system then user, exactly. */
const archivedPrompt = (system: string, user: string): string => `SYSTEM:\n${system}\n\nUSER:\n${user}`;

function unknownCall(error: string): ModelCall {
  return { answer: null, error, attempts: 0, latencyMs: 0, inputTokens: null, outputTokens: null };
}

/** Whole-document answers are unknown when the prompt cannot fit, before or (by reported usage) after the call. */
function withinLimit(run: Run, arm: Arm, estimated: number, reported: number | null): string | null {
  const { contextLimitTokens: limit } = run.options;
  if (arm !== "whole-document" || limit === null) return null;
  const reserve = run.frozen.manifest.model.answerParameters.max_completion_tokens;
  if (estimated + reserve > limit) return `whole-document prompt (~${estimated} tokens) exceeds the ${limit}-token model context`;
  return reported !== null && reported + reserve > limit ? `reported prompt tokens ${reported} leave no room in the ${limit}-token context` : null;
}

/** Retrieve, render, archive and ask one case under one arm; the captured context stays in `run.contexts`. */
async function answerCase(run: Run, arm: Arm, testCase: BenchmarkCase): Promise<CallRecord> {
  const { manifest } = run.frozen;
  const started = performance.now();
  const context = await buildArmContext(arm, run.options.project, run.corpus, testCase.query, manifest.context.tokenBudgetCappedArms);
  const retrievalMs = performance.now() - started;
  run.contexts.set(`${arm}|${testCase.id}`, context);
  const rendered = renderContext(context);
  const user = fillTemplate(manifest.context.userPrompt, { context: rendered, question: testCase.question });
  const prompt = archivedPrompt(manifest.context.systemPrompt, user);
  const stem = `${arm}--${testCase.id}`;
  await writeFile(path.join(run.options.out, "prompts", `${stem}.txt`), prompt);
  await writeFile(path.join(run.options.out, "contexts", `${stem}.json`), JSON.stringify(context, null, 2));
  const blocked = withinLimit(run, arm, estimateTokens(prompt), null);
  const { temperature, reasoning_effort, max_completion_tokens } = manifest.model.answerParameters;
  const settings = { model: manifest.model.answerAndCompile, temperature, reasoning_effort, max_completion_tokens, timeoutMs: run.options.timeoutMs };
  const raw = blocked ? unknownCall(blocked) : await askModel(manifest.context.systemPrompt, user, settings);
  const late = blocked ? null : withinLimit(run, arm, 0, raw.inputTokens);
  const call = late ? { ...raw, answer: null, error: late } : raw;
  return {
    caseId: testCase.id, arm, promptSha256: sha256(prompt), contextSha256: sha256(rendered), contextTokensEstimated: context.budget.estimatedTokens,
    retrievalMs, extraSpans: spanDelivery(context, run.frozen.extraSpans[testCase.id] ?? [] as RequiredSpan[]), call,
  };
}

function liveAnswers(records: CallRecord[], run: Run): AnswersInput {
  const answers: AnswerRow[] = records.filter((r) => r.call.answer).map((r) => ({ caseId: r.caseId, arm: r.arm, answer: r.call.answer! }));
  return {
    schemaVersion: 1,
    receipt: { kind: "live-model", model: run.frozen.manifest.model.answerAndCompile, manifestDigest: sha256(run.frozen.manifestText), note: "Answers generated by the pinned model from each arm's real context; failed, skipped or limit-exceeding calls have no row and are unknown." },
    answers,
  };
}

/**
 * Per-arm usage. `answerRecords` is one per case; `httpAttempts` counts every request actually sent
 * (retries included, skipped calls zero). Reported tokens come from each call's final attempt only: a failed
 * attempt's usage is never reported, so when `retriedCalls` > 0 the totals understate what was spent, and
 * `tokenTotalsComplete` says whether they can be read as the cost of everything sent. A total is null when any
 * record lacks that count.
 */
function usageTotals(records: CallRecord[]): Record<string, unknown> {
  const total = (pick: (c: ModelCall) => number | null): number | null =>
    records.some((r) => pick(r.call) === null) ? null : records.reduce((sum, r) => sum + pick(r.call)!, 0);
  const retriedCalls = records.filter((r) => r.call.attempts > 1).length;
  const callsMissingUsage = records.filter((r) => r.call.inputTokens === null || r.call.outputTokens === null).length;
  return {
    answerRecords: records.length, unknownAnswers: records.filter((r) => !r.call.answer).length,
    httpAttempts: records.reduce((sum, r) => sum + r.call.attempts, 0), retriedCalls, callsMissingUsage,
    inputTokens: total((c) => c.inputTokens), outputTokens: total((c) => c.outputTokens),
    tokenTotalsScope: "final attempt of each record only", tokenTotalsComplete: retriedCalls === 0 && callsMissingUsage === 0,
    latencyMs: records.reduce((sum, r) => sum + r.call.latencyMs, 0),
  };
}

async function writeJson(out: string, name: string, value: unknown): Promise<void> {
  await writeFile(path.join(out, name), JSON.stringify(value, null, 2));
}

/** Run every selected arm over every case, journaling each call as it completes, then score the captured contexts. */
export async function runLive(requested: LiveOptions): Promise<void> {
  requireEndpoint(process.env);
  const project = await resolveExisting(requested.project, "--project");
  const frozenDir = await resolveExisting(requested.frozen, "--frozen");
  const frozen = await loadFrozen(frozenDir);
  const corpus = await loadCorpus(project);
  if (corpus.sources.size === 0) throw new Error("--project has no sources/ files; point it at the compiled project");
  if (corpus.wikiPages.length === 0) throw new Error("--project has no compiled wiki pages; the wiki arms would silently be empty, so compile it first");
  validateInputs(frozen, corpus.sources);
  const out = await claimOutput(requested.out, [project, frozenDir]);
  const options = { ...requested, project, frozen: frozenDir, out };
  await mkdir(path.join(out, "prompts"));
  await mkdir(path.join(out, "contexts"));
  const run: Run = { options, frozen, corpus, contexts: new Map() };
  const arms: Arm[] = options.wholeDocument ? [...CAPPED_ARMS, "whole-document"] : CAPPED_ARMS;
  const records: CallRecord[] = [];
  try {
    for (const arm of arms) {
      for (const testCase of frozen.benchmark.cases) {
        const record = await answerCase(run, arm, testCase);
        records.push(record);
        await appendFile(path.join(options.out, "journal.jsonl"), `${JSON.stringify(record)}\n`);
      }
    }
    const answers = liveAnswers(records, run);
    await writeJson(options.out, "answers.json", answers);
    const report = await runBenchmark({
      dir: options.project, budget: frozen.manifest.context.tokenBudgetCappedArms, arms, python: options.python, command: "live.ts",
      captured: { contexts: run.contexts, corpus, benchmark: frozen.benchmarkRaw, answers },
    });
    await writeJson(options.out, "report.json", report);
    await writeJson(options.out, "summary.json", Object.fromEntries(arms.map((arm) => [arm, usageTotals(records.filter((r) => r.arm === arm))])));
    await writeJson(options.out, "receipt.json", { driverChecks: frozen.checks, wholeDocument: options.wholeDocument, contextLimitTokens: options.contextLimitTokens, timeoutMs: options.timeoutMs, manifestSha256: sha256(frozen.manifestText) });
  } catch (error) {
    await writeJson(options.out, "failure.json", { message: error instanceof Error ? error.message : String(error), recordsJournaled: records.length });
    throw error;
  }
  console.log(`wrote ${records.length} calls (${records.filter((r) => !r.call.answer).length} unknown) to ${options.out}`);
}

if (import.meta.main) await runLive(parseLiveArgs(process.argv.slice(2), process.env));
