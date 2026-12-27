/**
 * @file src/utils/record-time.ts
 * @description The times a caller may set instead of the current time, so that
 * a second attempt at the same work sends the model the same requests.
 *
 * A source records when it was ingested and a page when it was written, and
 * both reach the model: the source file is sent whole, and a compile shows the
 * model pages and the index. With the current time in them, two attempts at
 * the same work can send different requests.
 *
 * One form is accepted, the one the compiler itself writes
 * (`Date.prototype.toISOString`), so a given time and a measured one look the
 * same. Anything else is refused: replacing it with the current time would
 * silently undo what the caller asked for.
 *
 * The compile time lives in `AsyncLocalStorage`, like the other per-run
 * settings (`compiler/prompt-modifiers.ts`), so overlapping compiles in one
 * process never see each other's time.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const compileTimeScope = new AsyncLocalStorage<string | undefined>();

/** True for a real moment written exactly as `Date.prototype.toISOString` writes it. */
function isRecordTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

/**
 * Refuse a caller's time that is not in the accepted form. `undefined` means
 * "use the current time" and passes.
 *
 * @param name - The option's name, for the message.
 * @param value - What the caller gave.
 */
export function assertRecordTime(name: string, value: string | undefined): void {
  if (value === undefined || isRecordTime(value)) return;
  throw new Error(`${name} must be a UTC time as Date.toISOString() writes it, for example 2026-01-31T09:30:00.000Z`);
}

/** Run one compile with `time` as the time it records, or the current time when it is `undefined`. */
export function withCompileTime<T>(time: string | undefined, run: () => T): T {
  assertRecordTime("compiledAt", time);
  return compileTimeScope.run(time, run);
}

/** The time to record now: the running compile's given time, or the current time. */
export function recordTime(): string {
  return compileTimeScope.getStore() ?? new Date().toISOString();
}
