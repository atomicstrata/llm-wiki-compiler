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

/** Force a program and everything it started to end, without waiting. For a synchronous exit hook. */
export function killTreeNow(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    const { status } = spawnSync(taskkill(), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    if (status !== 0) child.kill("SIGKILL");
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group already ended.
  }
}

/** A running program that can be stopped. */
export interface StoppableProgram {
  /** Ask it to end, force it if it does not, and wait until it has. Takes a few seconds at most and never rejects. */
  stop(): Promise<void>;
  /** Force it to end without waiting. */
  kill(): void;
}

/** Whether anything of the program's group is still there. Windows cannot tell, so there the program itself decides. */
function isGroupRunning(child: ChildProcess): boolean {
  if (child.pid === undefined || process.platform === "win32") return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Control over a program that was just spawned with `detached: true`. */
export function stoppable(child: ChildProcess): StoppableProgram {
  let isClosed = child.pid === undefined;
  child.once("close", () => { isClosed = true; });
  const waitForEnd = async (ms: number): Promise<void> => {
    for (const end = Date.now() + ms; Date.now() < end && (!isClosed || isGroupRunning(child));) await delay(POLL_MS);
  };
  return {
    async stop() {
      if (process.platform === "win32") {
        // Windows cannot ask a console program to end, and finds its children only while it runs. Its number may be reused afterwards.
        if (!isClosed) killTreeNow(child);
        await waitForEnd(FORCED_MS);
        return;
      }
      signalTree(child, "SIGTERM");
      await waitForEnd(GRACE_MS);
      signalTree(child, "SIGKILL");
      await waitForEnd(FORCED_MS);
    },
    kill: () => killTreeNow(child),
  };
}
