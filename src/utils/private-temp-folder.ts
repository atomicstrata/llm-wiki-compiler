/**
 * @file src/utils/private-temp-folder.ts
 * @description A temporary folder for a copy of the user's file. It is removed
 * when the work ends, and also when llmwiki is interrupted, for example with
 * Ctrl-C, which would otherwise end it before any cleanup runs. A program working
 * in the folder is stopped first, because it could write there again. Nothing can
 * be cleaned up when llmwiki itself is killed outright (`kill -9`).
 */

import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import path from "node:path";
import * as output from "./output.js";
import type { StoppableProgram } from "./process-tree.js";

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

interface OpenFolder { path: string; program?: StoppableProgram }
/** Every folder in use. One interruption ends them all together, so none ends llmwiki while another is still stopping its program. */
const open = new Set<OpenFolder>();
let ending: Promise<void> | undefined;

/** Remove a folder. A failure is reported, never thrown: it must not hide why the work ended, or keep an interruption from ending it. */
function remove({ path: folder }: OpenFolder): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    output.status("!", output.warn(`Could not remove the temporary folder "${folder}", which may hold a copy of your file: ${(error as Error).message}`));
  }
}

function removeAll(): void {
  for (const folder of open) remove(folder);
  open.clear();
  stopListening();
}

/** Without a running program this is over before it returns, as a handler after this one may exit at once. */
async function end(signal: NodeJS.Signals): Promise<void> {
  // Counted now, because a one-time handler is gone once it has run. One of the listeners is ours.
  const isHandledElsewhere = process.listenerCount(signal) > 1;
  const programs = [...open].flatMap(({ program }) => program ?? []);
  if (programs.length > 0) await Promise.all(programs.map((program) => program.stop()));
  removeAll();
  // Listening replaced the normal ending. Whoever else listens will end llmwiki; if nobody does, ask for it again.
  if (!isHandledElsewhere) endBy(signal);
}

/** End llmwiki as the signal would have. Windows cannot send itself every signal, so there the exit code says which it was. */
function endBy(signal: NodeJS.Signals): void {
  if (process.platform === "win32") process.exit(128 + constants.signals[signal]);
  process.kill(process.pid, signal);
}

function onSignal(signal: NodeJS.Signals): void {
  if (ending !== undefined) return;
  ending = end(signal);
  void ending.then(() => { ending = undefined; });
}

/** Someone else's handler may exit while a program is still being stopped. */
function onExit(): void {
  for (const { program } of open) program?.kill();
  removeAll();
}

function startListening(): void {
  // First in line, because another handler may exit at once, and a one-time handler that already ran would not be counted.
  for (const signal of STOP_SIGNALS) process.prependListener(signal, onSignal);
  process.prependListener("exit", onExit);
}

function stopListening(): void {
  for (const signal of STOP_SIGNALS) process.removeListener(signal, onSignal);
  process.removeListener("exit", onExit);
}

/**
 * Run `use` with a new folder that only this user can open.
 * @param prefix - The start of the folder's name.
 * @param use - The work. It passes a program it starts there to `hold`, so that an interruption stops the program before the folder is removed.
 */
export async function withPrivateTempFolder<T>(prefix: string, use: (folder: string, hold: (program: StoppableProgram) => void) => Promise<T>): Promise<T> {
  const folder: OpenFolder = { path: await mkdtemp(path.join(tmpdir(), prefix)) };
  if (open.size === 0) startListening();
  open.add(folder);
  try {
    return await use(folder.path, (program) => { folder.program = program; });
  } finally {
    await ending;
    if (open.delete(folder)) {
      if (open.size === 0) stopListening();
      remove(folder);
    }
  }
}
