/**
 * @file src/compiler/concept-policy.ts
 * @description The explicit per-source concept budget of one compile run
 * (`llmwiki compile --max-concepts <n>`, SDK `maxConceptsPerSource`).
 *
 * The budget is opt-in. Omitted, nothing here is observable: the extraction
 * prompt keeps its "3-8 concepts" wording, the tool schema has no `maxItems`,
 * and the prompt-modifier digest is unchanged, so a project that never sets a
 * budget is never recompiled because this option exists.
 *
 * When set, the budget is one fact stated in three places that must agree:
 *  - the extraction prompt and the tool schema's `maxItems` tell the model;
 *  - {@link enforceConceptBudget} refuses an answer over it BEFORE page
 *    generation (an over-budget answer is a failure, never trimmed to fit,
 *    because trimming would silently choose which concepts to drop);
 *  - {@link conceptBudgetModifier} puts it in the prompt-modifier digest, so
 *    changing or clearing it recompiles the pages it shaped and repeating it
 *    recompiles nothing.
 *
 * The budget lives in `AsyncLocalStorage`, like the other per-run modifiers
 * (`prompt-modifiers.ts`), so overlapping SDK compiles of different projects
 * in one process do not see each other's budget.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** The largest explicit per-source concept budget a host (SDK or CLI) may select. */
export const MAX_CONCEPT_BUDGET = 20;

const budgetScope = new AsyncLocalStorage<number | undefined>();

/** Refuse a budget outside 1..{@link MAX_CONCEPT_BUDGET}; `undefined` means "no explicit budget". */
export function assertConceptBudget(limit: number | undefined): void {
  if (limit === undefined) return;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CONCEPT_BUDGET) {
    throw new Error(`maxConceptsPerSource must be an integer from 1 to ${MAX_CONCEPT_BUDGET}`);
  }
}

/** Run `run` with `limit` as this async call tree's explicit concept budget (refusing an invalid one first). */
export function withConceptBudget<T>(limit: number | undefined, run: () => T): T {
  assertConceptBudget(limit);
  return budgetScope.run(limit, run);
}

/** The explicit budget of the current run, or `undefined` when none was set. */
export function explicitConceptBudget(): number | undefined {
  return budgetScope.getStore();
}

/** Whether an extraction answer keeps the run's explicit budget. */
export function fitsConceptBudget(concepts: readonly unknown[]): boolean {
  return concepts.length <= (explicitConceptBudget() ?? Infinity);
}

/** Refuse an extraction answer over the run's explicit budget; with no budget the answer passes unchanged. */
export function enforceConceptBudget<T extends readonly unknown[]>(concepts: T): T {
  if (!fitsConceptBudget(concepts)) throw new Error(`Extraction exceeded the ${explicitConceptBudget()}-concept budget`);
  return concepts;
}

/** The budget as a prompt modifier value: present only when an explicit budget is set. */
export function conceptBudgetModifier(): string | undefined {
  return explicitConceptBudget()?.toString();
}
