/**
 * @file src/utils/known-failure.ts
 * @description A compile in steps that has already failed must not end by
 * asking for more answers: whatever they are, it cannot succeed, and waiting
 * would hide that. A page held for review counts too: a host compile has to put
 * every page live. An ordinary compile never waits, so nothing changes for it.
 */
import { CompilerOperationError } from "../sdk/compiler-model-scope.js";
import { AnswerPending } from "./answer-pending.js";

/** Run `work`. When it ends for want of an answer although the compile `hasFailed`, end it as that instead. */
export async function unlessFailed<T>(hasFailed: () => boolean, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AnswerPending && hasFailed()) throw new CompilerOperationError("compile_incomplete");
    throw error;
  }
}
