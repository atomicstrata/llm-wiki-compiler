/**
 * @file test/batch/fixtures/frontier-trace.ts
 * @description Opt-in progress trace for the closure-frontier child witnesses, for finding out WHERE a hung or slow
 * child is (the hosted Windows job timed out after 900 s with no output to say whether the child was building the
 * closure, stuck at the observed seam, or finished and unable to exit). It changes no protocol: the child's stdout stays
 * the one JSON line and its stderr stays empty; progress goes to a separate append-only FILE named by
 * `LLMWIKI_FRONTIER_TRACE`, and the test process prints a heartbeat with the file's newest line while it waits, so the
 * evidence is visible in a live CI log even while the child never returns. Without the variable nothing is written.
 * The child side imports only `node:fs`, so the bundled child needs no test runner.
 */
import { appendFileSync, readFileSync } from "node:fs";

/** The environment variable naming the trace file; unset means tracing is off. */
export const TRACE_ENV = "LLMWIKI_FRONTIER_TRACE";
/** One progress line per this many row writes, so a 15,000-write closure leaves a handful of lines, not thousands. */
export const TRACE_EVERY_WRITES = 1_000;
const STARTED_AT = Date.now();

/** Child side: append `message` with the child's elapsed milliseconds; a no-op when tracing is off. */
export function traceNote(message: string): void {
  const file = process.env[TRACE_ENV];
  if (file === undefined || file === "") return;
  appendFileSync(file, `${Date.now() - STARTED_AT}ms pid=${process.pid} ${message}\n`);
}

/** The newest trace line, or a note that none exists yet. */
export function lastTraceLine(file: string): string {
  try { return readFileSync(file, "utf8").trim().split("\n").at(-1) || "(trace empty: child has not started tracing)"; } catch { return "(no trace file yet)"; }
}

/**
 * Test side: every `everyMs` print, to this process's stderr, how long `label` has run and the child's newest trace line,
 * until the returned function is called. The timer is unref'd, so it can never keep the test process alive.
 */
export function startHeartbeat(label: string, file: string, everyMs: number): () => void {
  const startedAt = Date.now();
  const timer = setInterval(() => {
    process.stderr.write(`[frontier-trace] ${label} running ${Math.round((Date.now() - startedAt) / 1000)}s; child: ${lastTraceLine(file)}\n`);
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
