/**
 * @file test/fixtures/bounded-wait.ts
 * @description Deadline-bounded, cancellable waits and owned-process teardown for tests that start real child
 * processes (the compiled fake Codex launcher and the provider timeout witnesses). Nothing here waits without a
 * deadline, every timer is cancelled with its wait, and teardown names the pids it owns and proves them gone, so a
 * failing case cannot hang the suite or leave a process behind for the next case's directory removal to trip over.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

/** The longest any single wait lasts; a healthy child needs a few seconds at most, even a cold Windows start. */
export const WAIT_DEADLINE_MS = 15_000;
const WAIT_POLL_MS = 25;

/** Poll `check` until true, a deadline, or `signal` aborts (which throws its reason); never leaves a timer behind. */
export async function pollUntil(check: () => Promise<boolean> | boolean, what: string, signal?: AbortSignal): Promise<void> {
  const stopAt = Date.now() + WAIT_DEADLINE_MS;
  while (!(await check())) {
    signal?.throwIfAborted();
    if (Date.now() >= stopAt) throw new Error(`timed out waiting for ${what}`);
    await delay(WAIT_POLL_MS, undefined, { signal }).catch(() => signal?.throwIfAborted());
  }
}

/** Await `promise`, but never longer than the deadline; the deadline timer is cancelled either way. */
export async function withinDeadline<T>(promise: Promise<T>, what: string): Promise<T> {
  const cancel = new AbortController();
  const expired = delay(WAIT_DEADLINE_MS, undefined, { signal: cancel.signal }).then(() => { throw new Error(`timed out waiting for ${what}`); });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    cancel.abort();
    expired.catch(() => undefined);
  }
}

/** Whether `pid` is gone: only ESRCH proves it (EPERM or success mean a process still holds the pid). */
export function isGone(pid: number): boolean {
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

/** Distinct, valid pids, in order; a journal that recorded garbage or a repeat must not pass for a process. */
export function distinctPids(pids: number[], expectedCount: number): number[] {
  const distinct = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
  if (distinct.length !== expectedCount || distinct.length !== pids.length) {
    throw new Error(`expected ${expectedCount} distinct valid pids, got [${pids.join(", ")}]`);
  }
  return distinct;
}

/** Wait until each pid reports ESRCH and remember it in `observedGone`, so nothing is ever signalled afterwards. */
export async function expectGone(pids: number[], observedGone: Set<number>): Promise<void> {
  for (const pid of pids) {
    await pollUntil(() => isGone(pid), `process ${pid} to be gone`);
    observedGone.add(pid);
  }
}

/**
 * Kill the tree rooted at `pid` once: a process group on POSIX (the case spawned it detached), `taskkill /T /F` on
 * Windows. Only for a pid the caller owns and has not seen gone; any taskkill exit status is accepted because the
 * caller verifies the outcome with {@link expectGone}.
 */
export async function killTreeOnce(pid: number): Promise<void> {
  if (process.platform !== "win32") {
    try { process.kill(-pid, "SIGKILL"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    return;
  }
  const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  await withinDeadline(once(killer, "exit"), `taskkill of ${pid}`);
}

/**
 * Kill what is still running of `pids`, one tree at a time. A pid already observed gone is never signalled (the number
 * may belong to someone else by now), and one a sibling's tree kill took with it is re-checked, not killed again.
 */
export async function killSurvivors(pids: number[], observedGone: Set<number>): Promise<void> {
  for (const pid of pids) {
    if (observedGone.has(pid)) continue;
    if (isGone(pid)) observedGone.add(pid);
    else await killTreeOnce(pid);
  }
}
