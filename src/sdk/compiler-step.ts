/**
 * @file A compile that can wait for its model answers. Each step runs the
 * ordinary compile from the start, on a fresh copy of the project, with the
 * answers the host has saved. Where one is missing the step goes on with all
 * work that does not need it, and ends by naming the requests still open.
 *
 * Not exported from the package yet: the check that a step has the same input
 * as the one before, the check of saved answers, and sources read in sections
 * are still missing.
 */
import path from "node:path";
import { loadReviewPolicy } from "../review/config.js";
import { isPolicyOff } from "../review/policy.js";
import { AnswerPending } from "../utils/answer-pending.js";
import { captureCompileOptions } from "../utils/compile-progress.js";
import type { CompileResult } from "../utils/types.js";
import { CompilerOperationError } from "./compiler-model-scope.js";
import { runCompilerOperation } from "./compiler-operation.js";
import type { CompilerChatCall, CompilerEmbeddingCall, CompilerOperationModels, CompilerOperationRequest } from "./compiler-operation-types.js";
import { compilerRequestId, type CompilerRequest } from "./compiler-request-id.js";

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
export type CompilerStepRequest = Omit<CompileRequest, "kind" | "models" | "compiledAt"> & Readonly<{
  /** The same for every step of a compile; with the current time every step would ask for everything again. */
  compiledAt: string;
  models: CompilerStepModels;
  /** The host's label for what shapes an answer and the compiler cannot see, such as a token limit. Part of every id. */
  modelSettings: string;
}>;

/** How a step ended. */
export type CompilerStepResult =
  | { readonly status: "done"; readonly result: CompileResult }
  | { readonly status: "waiting"; readonly pending: readonly string[] };

/** The answers of one step: every request is looked up once, and the missing ones are kept by id. */
class StepAnswers {
  readonly pending = new Set<string>();
  private readonly asked = new Map<string, Promise<unknown>>();

  constructor(private readonly models: CompilerStepModels, private readonly modelSettings: string) {}

  /** The answer to `request`, or {@link AnswerPending} when the host has none. Equal requests share one. */
  private answer<T>(request: CompilerRequest, lookUp: (call: CompilerCallId) => Promise<T | undefined>): Promise<T> {
    const id = compilerRequestId(request, this.modelSettings);
    const known = this.asked.get(id) ?? this.lookedUp(id, () => lookUp({ id, attempt: request.kind === "chat" ? request.attempt : 1 }));
    this.asked.set(id, known);
    return known as Promise<T>;
  }

  /** Look one id up, noting it when there is no answer. */
  private async lookedUp<T>(id: string, lookUp: () => Promise<T | undefined>): Promise<T> {
    const found = await lookUp();
    // A copy, because an equal request may read it after the host has used its list for another answer.
    if (found !== undefined) return structuredClone(found);
    this.pending.add(id);
    throw new AnswerPending();
  }

  /** The callbacks the ordinary operation runs with. */
  callbacks(): Pick<CompilerOperationModels, "complete" | "embed"> {
    const { chat, extraction, embedding, complete, embed } = this.models;
    return {
      complete: (call) => {
        const model = call.purpose === "compile.extract-concepts" ? extraction ?? chat : chat;
        return this.answer({ kind: "chat", call, model, attempt: 1 }, (name) => complete({ ...call, ...name }));
      },
      embed: (call) => this.answer({ kind: "embedding", call, model: embedding }, (name) => embed({ ...call, ...name })),
    };
  }
}

/** Refuse what a step cannot do before the first request is asked for. */
async function requireStep(request: CompilerStepRequest): Promise<void> {
  if (typeof request.compiledAt !== "string" || typeof request.modelSettings !== "string") throw new CompilerOperationError("operation_invalid");
  if (request.sectionBytes !== undefined) throw new CompilerOperationError("unsupported_option");
  // A page that is sent to review never becomes part of the result, so such a compile cannot end.
  if (!isPolicyOff(await loadReviewPolicy(path.resolve(request.root)))) throw new CompilerOperationError("unsupported_option");
}

/**
 * Run one step of a compile. `request.root` is a fresh copy of the project; the
 * host keeps it only after `done`. A failure rejects as in
 * {@link runCompilerOperation}, also when other answers are missing.
 */
export async function runCompilerStep(request: CompilerStepRequest): Promise<CompilerStepResult> {
  const { modelSettings, models: given, ...options } = captureCompileOptions({ ...request, content: { ...request.content } });
  // As with the options, what counts is the call: the ids and the vectors must name the same models to the end.
  const models = { ...given, chat: { ...given.chat }, extraction: given.extraction && { ...given.extraction }, embedding: { ...given.embedding } };
  await requireStep(request);
  const answers = new StepAnswers(models, modelSettings);
  try {
    const result = await runCompilerOperation({ ...options, kind: "compile", models: { ...models, ...answers.callbacks() } });
    if (answers.pending.size === 0) return { status: "done", result };
  } catch (error) {
    if (!(error instanceof AnswerPending)) throw error;
  }
  return { status: "waiting", pending: [...answers.pending] };
}
