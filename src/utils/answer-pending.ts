/**
 * @file src/utils/answer-pending.ts
 * @description The signal of a compile in steps that a model answer is not
 * there yet. It is thrown where the answer is needed and is not a failure: no
 * layer on the way may report, wrap, retry or swallow it, and work that does
 * not need the answer goes on, so one step finds every request it can.
 */

/** Thrown in place of a model answer the host does not have yet. */
export class AnswerPending extends Error {
  constructor() {
    super("answer_pending");
    this.name = "AnswerPending";
  }
}

/** Do `work` for each item, one after the other: a failure ends it at once, and a missing answer only once every item had its turn. */
export async function inTurn<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let pending: AnswerPending | undefined;
  for (const item of items) {
    try {
      results.push(await work(item));
    } catch (error) {
      if (!(error instanceof AnswerPending)) throw error;
      pending = error;
    }
  }
  if (pending) throw pending;
  return results;
}
