/**
 * @file src/utils/compile-progress.ts
 * @description How far a running compile has got, told to a host's callback as
 * step names and counts only: never source text, page text, names or prompts.
 *
 * What a host may rely on: within one compile each step's `finished` and
 * `total` never go down, and `finished` never passes `total`. A total can grow,
 * because reading a source can bring in others that share a page with it.
 *
 * The callback never affects the compile. It is not awaited, and anything it
 * throws or rejects with is dropped, because a page must not be lost over a
 * progress display. It does run on the compile's own thread, so slow
 * synchronous work in it slows the compile down.
 *
 * The run's counts live in `AsyncLocalStorage`, like its other settings
 * (`record-time.ts`), so overlapping compiles in one process stay apart, and
 * the steps need no argument passed down to report.
 */

import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";

/** The steps a compile reports, in the order it takes them. */
export type CompileStep = "reading-sources" | "writing-pages" | "writing-seed-pages" | "updating-index" | "embedding";

/** One report: `finished` of `total` items of `step` are done. */
export interface CompileProgress {
  readonly step: CompileStep;
  readonly finished: number;
  readonly total: number;
}

/** A host's callback; see the file comment for what it may rely on. */
export type OnCompileProgress = (progress: CompileProgress) => void;

interface ProgressRun {
  readonly onProgress: OnCompileProgress;
  readonly counts: Map<CompileStep, { finished: number; total: number }>;
}

const progressScope = new AsyncLocalStorage<ProgressRun | undefined>();

/** Run one compile, reporting to `onProgress` when it is given. */
export function withCompileProgress<T>(onProgress: OnCompileProgress | undefined, run: () => T): T {
  return progressScope.run(onProgress && { onProgress, counts: new Map() }, run);
}

/** Refuse a callback that is not a function: calling it would fail silently. */
export function assertProgressCallback(onProgress: unknown): void {
  if (onProgress !== undefined && typeof onProgress !== "function") throw new Error("onProgress must be a function");
}

/** The options of a compile that stay the caller's own objects in a plain copy. */
interface CallerOwned {
  readonly onProgress?: OnCompileProgress;
  readonly rebuildSources?: readonly string[];
}

/**
 * A host's `options` as they are at the call, whatever it does with them
 * afterwards. Call it before anything is awaited and before a compile enters
 * any scope of its own: the callback is tied to the async context it was
 * passed in, because a search or compile it starts must be the host's, not
 * refused or counted as part of this one.
 */
export function captureCompileOptions<T extends CallerOwned>(options: T): T {
  const { onProgress, rebuildSources } = options;
  return {
    ...options,
    ...(typeof onProgress === "function" ? { onProgress: AsyncResource.bind(onProgress) } : {}),
    // Anything but a list is left for the check that refuses it.
    ...(Array.isArray(rebuildSources) ? { rebuildSources: [...rebuildSources] } : {}),
  };
}

/** Add `items` to what `step` has to do. A step with nothing to do is not reported. */
export function expectWork(step: CompileStep, items: number): void {
  const run = progressScope.getStore();
  if (!run || items === 0) return;
  const count = run.counts.get(step) ?? { finished: 0, total: 0 };
  run.counts.set(step, count);
  count.total += items;
  report(run, step);
}

/** Record that `items` more of `step` are done. */
export function workDone(step: CompileStep, items = 1): void {
  const run = progressScope.getStore();
  const count = run?.counts.get(step);
  if (!run || !count) return;
  count.finished += items;
  report(run, step);
}

/** Hand the step's counts to the callback, and drop whatever it throws or rejects with. */
function report({ onProgress, counts }: ProgressRun, step: CompileStep): void {
  const { finished, total } = counts.get(step)!;
  try {
    // The declared type returns nothing, but an async function is accepted there too.
    Promise.resolve(onProgress({ step, finished, total }) as unknown).catch(() => {});
  } catch {
    // The host's own failure; see the file comment.
  }
}
