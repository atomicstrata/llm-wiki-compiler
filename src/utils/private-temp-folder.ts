/**
 * @file src/utils/private-temp-folder.ts
 * @description A temporary folder for a copy of the user's file. It is removed
 * when the work ends, and also when the program is interrupted, for example with
 * Ctrl-C, which would otherwise end it before any cleanup runs.
 */

import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
/** Another program may still be writing there for a moment while it is being stopped. */
const REMOVE = { recursive: true, force: true, maxRetries: 3 } as const;

/**
 * Run `use` with a new folder that only this user can open.
 * @param prefix - The start of the folder's name.
 * @param use - The work. Its signal aborts on an interruption, to stop a program it started.
 */
export async function withPrivateTempFolder<T>(prefix: string, use: (folder: string, interrupted: AbortSignal) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(path.join(tmpdir(), prefix));
  const interruption = new AbortController();
  const stopListening = (): void => { for (const signal of STOP_SIGNALS) process.removeListener(signal, onSignal); };
  const onSignal = (signal: NodeJS.Signals): void => {
    stopListening();
    interruption.abort();
    rmSync(folder, REMOVE);
    // Listening replaced the normal ending. Whoever is left will end the program; if nobody is, ask for it again.
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  // First in line, because another handler may exit at once, and a one-time handler that already ran is no longer counted.
  for (const signal of STOP_SIGNALS) process.prependListener(signal, onSignal);
  try {
    return await use(folder, interruption.signal);
  } finally {
    stopListening();
    await rm(folder, REMOVE);
  }
}
