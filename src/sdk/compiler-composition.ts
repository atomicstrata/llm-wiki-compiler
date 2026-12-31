/**
 * Version-locked standard SDK composition support. The facade normalizes its
 * root once, then constructs core with the original options and grant properties.
 * Quiet output must use core's AsyncLocalStorage instance, not a bundled copy.
 */
export { createWikiCoreAtRoot } from "./core.js";
export { withQuiet } from "../utils/output.js";
export type * from "./core-types.js";
export { initProjectAtRoot } from "./scale-facade.js";
export { runCompilerOperation } from "./compiler-operation.js";
export { CompilerOperationError, type CompilerPageLimit } from "./compiler-model-scope.js";
export { runCompilerStep, type CompilerCallId, type CompilerStepModels, type CompilerStepRequest, type CompilerStepResult } from "./compiler-step.js";
export { checkCompilerAnswer, type CompilerAnswerProblem, type CompilerUnusableAnswer } from "./compiler-answer.js";
export { COMPILER_STEP_CONTRACT, compilerRequestId, type CompilerRequest } from "./compiler-request-id.js";
export type * from "./compiler-operation-types.js";
