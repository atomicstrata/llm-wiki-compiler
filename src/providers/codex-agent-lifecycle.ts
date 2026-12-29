/**
 * Process-tree custody for active Codex CLI invocations.
 *
 * Codex runs in detached process groups so timeout termination reaches every
 * descendant. This registry preserves that custody when the llmwiki parent is
 * interrupted or exits, and removes invocation-owned temporary directories.
 */

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { killTreeNow, signalTree } from "../utils/process-tree.js";

interface ActiveCodexProcess {
  child: ChildProcessWithoutNullStreams;
  closed: Promise<void>;
  cwd: string;
  graceMs: number;
}

const activeProcesses = new Map<number, ActiveCodexProcess>();
const cwdRemovals = new Map<string, Promise<void>>();
const EXIT_WAIT_MS = 1_000;
let interrupting = false;

/** Wait a bounded interval without retaining any invocation resources. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Remove one invocation cwd, sharing a single in-flight removal between the
 * provider's own cleanup and parent interruption. Both start within
 * milliseconds of the child's exit, and two concurrent recursive removals of
 * one tree race each other: under Bun one can settle before the tree is gone.
 * The interrupt path exits right after its removal settles, so it must await
 * the removal that actually finishes the tree.
 */
export function removeCodexCwd(cwd: string): Promise<void> {
  const pending = cwdRemovals.get(cwd);
  if (pending) return pending;
  const removal = rm(cwd, { recursive: true, force: true })
    .finally(() => cwdRemovals.delete(cwd));
  cwdRemovals.set(cwd, removal);
  return removal;
}

/** Gracefully stop, force the tree, await pipe closure, and clean its cwd. */
async function stopForInterrupt(entry: ActiveCodexProcess): Promise<void> {
  signalTree(entry.child, "SIGTERM");
  await delay(entry.graceMs);
  signalTree(entry.child, "SIGKILL");
  await Promise.race([entry.closed, delay(EXIT_WAIT_MS)]);
  await removeCodexCwd(entry.cwd);
}

/** Own parent interruption while at least one detached Codex tree is live. */
async function interrupt(signal: "SIGINT" | "SIGTERM"): Promise<void> {
  if (interrupting) return;
  interrupting = true;
  try {
    await Promise.allSettled([...activeProcesses.values()].map(stopForInterrupt));
  } finally {
    process.exit(signal === "SIGINT" ? 130 : 143);
  }
}

const onSigint = (): void => { void interrupt("SIGINT"); };
const onSigterm = (): void => { void interrupt("SIGTERM"); };
const onExit = (): void => {
  for (const entry of activeProcesses.values()) {
    try {
      killTreeNow(entry.child);
    } finally {
      try {
        rmSync(entry.cwd, { recursive: true, force: true });
      } catch {
        // Exit hooks cannot retry asynchronously; continue cleaning other entries.
      }
    }
  }
};

/** Install parent-lifecycle handlers only while Codex owns live resources. */
function installHandlers(): void {
  if (activeProcesses.size !== 1) return;
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.once("exit", onExit);
}

/** Remove idle handlers so unrelated commands retain their prior lifecycle. */
function removeHandlers(): void {
  if (activeProcesses.size > 0 || interrupting) return;
  process.removeListener("SIGINT", onSigint);
  process.removeListener("SIGTERM", onSigterm);
  process.removeListener("exit", onExit);
}

/** Register one detached Codex invocation and return its artifact-cleanup release. */
export function registerCodexProcess(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  graceMs: number,
): () => void {
  if (child.pid === undefined) return () => undefined;
  const pid = child.pid;
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  activeProcesses.set(pid, { child, closed, cwd, graceMs });
  installHandlers();
  return () => {
    activeProcesses.delete(pid);
    removeHandlers();
  };
}
