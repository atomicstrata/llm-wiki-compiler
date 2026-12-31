/**
 * @file A compile that can wait for its model answers. Each step runs the
 * ordinary compile from the start, on a fresh copy of the project, with the
 * answers the host has saved. Where one is missing the step goes on with all
 * work that does not need it, and ends by naming the requests still open.
 *
 * Sources read in sections are not supported yet.
 */
import path from "node:path";
import { loadReviewPolicy } from "../review/config.js";
import { isPolicyOff } from "../review/policy.js";
import { AnswerPending } from "../utils/answer-pending.js";
import { captureCompileOptions } from "../utils/compile-progress.js";
import type { CompileResult } from "../utils/types.js";
import { CompilerOperationError } from "./compiler-model-scope.js";
import { checkCompilerAnswer, type CompilerAnswerProblem } from "./compiler-answer.js";
import { runOperation } from "./compiler-operation.js";
import type { CompilerChatCall, CompilerEmbeddingCall, CompilerOperationModels, CompilerOperationRequest } from "./compiler-operation-types.js";
import { compilerRequestId, type CompilerRequest } from "./compiler-request-id.js";
import { compilerRunId } from "./compiler-run-id.js";

/** What the host saves an answer under. */
export interface CompilerCallId {
  /** Hash of the whole request. */
  readonly id: string;
  /** 1, or 2 when a section is asked for again after an unusable answer. */
  readonly attempt: number;
}

/** The models of a step: each callback gives the saved answer, or `undefined` when there is none yet. */
export interface CompilerStepModels extends Omit<CompilerOperationModels, "complete" | "embed"> {
  readonly complete: (request: CompilerChatCall & CompilerCallId) => Promise<string | undefined>;
  readonly embed: (request: CompilerEmbeddingCall & CompilerCallId) => Promise<readonly (readonly number[])[] | undefined>;
}

type CompileRequest = Extract<CompilerOperationRequest, { kind: "compile" }>;

/** The input of one step: a `runCompilerOperation` compile whose answers may be missing. */
export type CompilerStepRequest = Omit<CompileRequest, "kind" | "models" | "compiledAt" | "sectionBytes"> & Readonly<{
  /** The same for every step of a compile; with the current time every step would ask for everything again. */
  compiledAt: string;
  models: CompilerStepModels;
  /** The host's label for what shapes an answer and the compiler cannot see, such as a token limit. Part of every id. */
  modelSettings: string;
  /** From the first step's result. A step on a changed project, or with other options, rejects with `step_mismatch`. */
  runId?: string;
}>;

/** How a step ended. */
export type CompilerStepResult =
  | { readonly status: "done"; readonly runId: string; readonly result: CompileResult }
  | { readonly status: "waiting"; readonly runId: string; readonly pending: readonly string[] };

/** The answers of one step: every request is looked up once, and the missing ones are kept by id. */
class StepAnswers {
  readonly pending = new Set<string>();
  readonly unusable = new Map<string, CompilerAnswerProblem>();
  private readonly asked = new Map<string, Promise<unknown>>();

  constructor(private readonly models: CompilerStepModels, private readonly modelSettings: string) {}

  /** The answer to `request`, or {@link AnswerPending} when the host has none. Equal requests share one. */
  private answer<T>(request: CompilerRequest, lookUp: (call: CompilerCallId) => Promise<T | undefined>): Promise<T> {
    const id = compilerRequestId(request, this.modelSettings);
    const known = this.asked.get(id) ?? this.lookedUp(id, request, () => lookUp({ id, attempt: request.kind === "chat" ? request.attempt : 1 }));
    this.asked.set(id, known);
    return known as Promise<T>;
  }

  /** Look one id up, noting it when there is no answer or one that does not fit. */
  private async lookedUp<T>(id: string, request: CompilerRequest, lookUp: () => Promise<T | undefined>): Promise<T> {
    // A copy, because an equal request may read it after the host has used its list for another answer.
    const found = structuredClone(await lookUp());
    if (found === undefined) {
      this.pending.add(id);
      throw new AnswerPending();
    }
    const reason = checkCompilerAnswer(request, found);
    return reason ? this.refuse(id, reason) : found;
  }

  /** Note an answer to replace. The work that needs it waits, as for a missing one, so a step finds all of them. */
  private refuse(id: string, reason: CompilerAnswerProblem): never {
    this.unusable.set(id, reason);
    throw new AnswerPending();
  }

  /** The chat request `call` stands for. */
  private chatRequest(call: CompilerChatCall): CompilerRequest {
    const { chat, extraction } = this.models;
    return { kind: "chat", call, model: call.purpose === "compile.extract-concepts" ? extraction ?? chat : chat, attempt: 1 };
  }

  /** Note that the compile cannot use the answer to `call`, although it fits. */
  readonly onUnusable = (call: CompilerChatCall): never => this.refuse(
    compilerRequestId(this.chatRequest(call), this.modelSettings), call.purpose === "compile.extract-concepts" ? "unusable_concepts" : "empty_text",
  );

  /** The callbacks the ordinary operation runs with. */
  callbacks(): Pick<CompilerOperationModels, "complete" | "embed"> {
    const { embedding, complete, embed } = this.models;
    return {
      complete: (call) => this.answer(this.chatRequest(call), (name) => complete({ ...call, ...name })),
      embed: (call) => this.answer({ kind: "embedding", call, model: embedding }, (name) => embed({ ...call, ...name })),
    };
  }
}

/** Refuse a request that is incomplete or asks for what a step cannot do. */
function requireStep(request: CompilerStepRequest): void {
  if (typeof request.compiledAt !== "string" || typeof request.modelSettings !== "string") throw new CompilerOperationError("operation_invalid");
  if (Object.hasOwn(request, "sectionBytes")) throw new CompilerOperationError("unsupported_option");
}

/**
 * Run one step of a compile. `request.root` is a fresh copy of the project that
 * nothing else writes to until the step has ended; the host keeps it only after
 * `done`. A failure rejects as in `runCompilerOperation`, also when other
 * answers are missing. Answers that cannot be used reject with
 * `answer_unusable` and their ids; the host replaces them and calls again.
 */
export async function runCompilerStep(request: CompilerStepRequest): Promise<CompilerStepResult> {
  const { modelSettings, runId: expected, models: given, ...options } = captureCompileOptions({ ...request, content: { ...request.content } });
  // As with the options, what counts is the call: the ids and the vectors must name the same models to the end.
  const models = { ...given, chat: { ...given.chat }, extraction: given.extraction && { ...given.extraction }, embedding: { ...given.embedding } };
  requireStep(request);
  // Once and before anything is awaited: a relative path must name the same copy to the end.
  const root = path.resolve(options.root);
  const runId = await compilerRunId(root, { options, models, modelSettings });
  if (expected !== undefined && expected !== runId) throw new CompilerOperationError("step_mismatch");
  // A page that is sent to review never becomes part of the result, so such a compile cannot end.
  if (!isPolicyOff(await loadReviewPolicy(root))) throw new CompilerOperationError("unsupported_option");
  const answers = new StepAnswers(models, modelSettings);
  try {
    const result = await runOperation({ ...options, root, kind: "compile", models: { ...models, ...answers.callbacks() } }, answers.onUnusable);
    if (answers.pending.size + answers.unusable.size === 0) return { status: "done", runId, result: result as CompileResult };
  } catch (error) {
    if (!(error instanceof AnswerPending)) throw error;
  }
  if (answers.unusable.size > 0) {
    throw new CompilerOperationError("answer_unusable", { answers: [...answers.unusable].map(([id, reason]) => ({ id, reason })) });
  }
  return { status: "waiting", runId, pending: [...answers.pending] };
}
