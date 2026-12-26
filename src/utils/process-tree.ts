/**
 * @file src/utils/process-tree.ts
 * @description Stops a program together with everything it started. The program
 * must be spawned with `detached: true`, which gives it a process group of its
 * own on macOS and Linux; Windows finds the children itself. A child that leaves
 * the group on purpose is not reached.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** How long a program may take to end after it is asked to, before it is forced. */
const GRACE_MS = 2_000;
/** How long to wait for a forced end. */
const FORCED_MS = 2_000;
const POLL_MS = 10;
/** Named in full, because PATH may lack it or name another program first. */
const taskkill = (): string => path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");

/** Signal a program and everything it started. */
export function signalTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    const args = ["/PID", String(child.pid), "/T"];
    if (signal === "SIGKILL") args.push("/F");
    const killer = spawn(taskkill(), args, { stdio: "ignore", windowsHide: true });
    killer.once("error", () => child.kill(signal));
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill(signal);
  }
}

/**
 * Force a program and everything it started to end, without waiting. For a synchronous exit hook.
 * @returns Whether the system accepted this for all of them.
 */
export function killTreeNow(child: ChildProcess): boolean {
  if (child.pid === undefined) return true;
  if (process.platform === "win32") {
    const { status } = spawnSync(taskkill(), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", timeout: FORCED_MS, windowsHide: true });
    if (status !== 0) child.kill("SIGKILL");
    return status === 0;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
    return true;
  } catch (error) {
    // The group may already have ended.
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** A running program that can be stopped. */
export interface StoppableProgram {
  /**
   * Ask it to end, force it if it does not, and wait until it has. Takes a few
   * seconds at most and never rejects. Asking again gives the same answer.
   * @returns Whether it and what it started were seen to end. When false, it may still be writing.
   */
  stop(): Promise<boolean>;
  /** Force it to end without waiting. @returns Whether it had already ended. After a forced end that is not known yet. */
  kill(): boolean;
}

/** Whether anything of the program's group is still there. Not known on Windows, which has no such groups. */
function isGroupRunning(child: ChildProcess): boolean {
  if (child.pid === undefined || process.platform === "win32") return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * Control over a program that was just spawned with `detached: true`. On Windows,
 * something it started and left running when it ended by itself is not found.
 */
export function stoppable(child: ChildProcess, { graceMs = GRACE_MS, forcedMs = FORCED_MS } = {}): StoppableProgram {
  let isClosed = child.pid === undefined;
  let stopping: Promise<boolean> | undefined;
  child.once("close", () => { isClosed = true; });
  const hasEnded = (): boolean => isClosed && !isGroupRunning(child);
  const endsWithin = async (ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; !hasEnded();) {
      if (Date.now() >= end) return false;
      await delay(POLL_MS);
    }
    return true;
  };
  const stopNow = async (): Promise<boolean> => {
    // Once it has ended, its number may belong to another program, so nothing is sent.
    if (hasEnded()) return true;
    if (process.platform === "win32") {
      // Windows cannot ask a console program to end, and finds its children only while it runs.
      const wasForced = killTreeNow(child);
      return await endsWithin(forcedMs) && wasForced;
    }
    signalTree(child, "SIGTERM");
    if (await endsWithin(graceMs)) return true;
    signalTree(child, "SIGKILL");
    return endsWithin(forcedMs);
  };
  return {
    stop: () => stopping ??= stopNow(),
    kill: () => {
      if (hasEnded()) return true;
      killTreeNow(child);
      return false;
    },
  };
}
