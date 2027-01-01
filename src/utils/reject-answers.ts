/**
 * @file src/utils/reject-answers.ts
 * @description How the compiler says that it cannot use a model's answer. It
 * is a file of its own, next to the call that got the answer, because only a
 * compile in steps has a host that can replace it.
 */
import type { CompilerAnswerProblem } from "../sdk/compiler-answer.js";
import { compilerModelScope } from "../sdk/compiler-model-scope.js";

/**
 * Say that the answers with these `ids` cannot be used, and why. A compile in
 * steps then names them to its host and goes on with other work, so this
 * throws; for any other compile it does nothing, and the caller treats the
 * answer as failed.
 */
export function rejectAnswers(ids: readonly string[], reason: CompilerAnswerProblem): void {
  compilerModelScope()?.rejectAnswers(ids, reason);
}
