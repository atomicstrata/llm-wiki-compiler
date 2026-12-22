/**
 * @file test/fixtures/simulated-interrupt-preload.ts
 * @description Test-only preload that SIMULATES parent interrupt signals inside the real built CLI process, for the
 * hosts where a test cannot deliver them (Windows: `child.kill("SIGINT")` terminates the process abruptly and never
 * runs its handlers). It is NOT keyboard (Ctrl+C) or OS signal delivery. Once the fake Codex has journalled
 * readiness, it emits each configured signal on `process`, which runs exactly the handlers the production code
 * installed with `process.on`, in a real CLI process, with no production hook. Configuration comes from three
 * variables the test sets on the CLI child only:
 *  - `LLMWIKI_TEST_SIMULATED_INTERRUPT_READY`: absolute path whose complete content means the fake is ready;
 *  - `LLMWIKI_TEST_SIMULATED_INTERRUPT_SIGNALS`: comma-separated signal names, delivered in order;
 *  - `LLMWIKI_TEST_SIMULATED_INTERRUPT_RECEIPT`: absolute path that receives one line per signal that reached a handler.
 * With any unset it does nothing, so it can be preloaded unconditionally.
 */
import { appendFileSync, readFileSync } from "node:fs";

/** Poll interval for the readiness journal; the fake's startup, not this, bounds the wait. */
const READY_POLL_MS = 25;
/** The complete readiness journal the fake writes; a partial write is not ready. */
const READY_JOURNAL = "ready\n";

const readyPath = process.env.LLMWIKI_TEST_SIMULATED_INTERRUPT_READY;
const receiptPath = process.env.LLMWIKI_TEST_SIMULATED_INTERRUPT_RECEIPT;
const signals = (process.env.LLMWIKI_TEST_SIMULATED_INTERRUPT_SIGNALS ?? "").split(",").filter(Boolean);

/** Whether the fake has finished writing its readiness journal. */
function fakeIsReady(path: string): boolean {
  try { return readFileSync(path, "utf8") === READY_JOURNAL; } catch { return false; }
}

/**
 * Emit every signal synchronously and in order (the production handler marks the interruption before it first
 * yields, so a later emit finds it already underway) and append each one that reached a listener to the receipt,
 * so the parent test can assert exactly what was delivered.
 */
function deliver(): void {
  for (const signal of signals) {
    const reachedAHandler = process.emit(signal as NodeJS.Signals, signal as NodeJS.Signals);
    if (reachedAHandler && receiptPath) appendFileSync(receiptPath, `${signal}\n`);
  }
}

if (readyPath && receiptPath && signals.length > 0) {
  const poll = setInterval(() => {
    if (!fakeIsReady(readyPath)) return;
    clearInterval(poll);
    deliver();
  }, READY_POLL_MS);
}
