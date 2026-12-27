/**
 * @file test/process-tree.test.ts
 * @description Stopping a program says whether it really ended, so that its files
 * are not removed while it may still write, and never signals a program that is gone.
 */

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { stoppable } from "../src/utils/process-tree.js";

const SHORT = { graceMs: 20, forcedMs: 20 };
const started: ChildProcess[] = [];
afterEach(() => { for (const child of started.splice(0)) child.kill("SIGKILL"); });

/** A real program that runs `code`, ready once it has printed. */
async function program(code: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", code], { detached: true, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  started.push(child);
  await once(child.stdout!, "data");
  return child;
}

describe("stopping a program", () => {
  it("says that it ended, and does the work once however often it is asked", async () => {
    const child = await program(`console.log("up"); setInterval(() => {}, 1000);`);
    const { stop, kill } = stoppable(child);
    const first = stop();
    expect(stop()).toBe(first);
    expect(await first).toBe(true);
    expect(child.exitCode ?? child.signalCode).not.toBeNull();
    expect(kill()).toBe(true);
  });

  it("says that a forced program has ended only once that was seen", async () => {
    const child = await program(`console.log("up"); setInterval(() => {}, 1000);`);
    const { kill } = stoppable(child);
    const closed = once(child, "close");
    expect(kill()).toBe(false);
    await closed;
    expect(kill()).toBe(true);
  });

  it("says that the end is not certain when it is not seen in time", async () => {
    const child = await program(`console.log("up"); setInterval(() => {}, 1000);`);
    // The same program, but its end is never reported.
    const unseen = Object.assign(new EventEmitter(), { pid: child.pid, kill: () => true }) as unknown as ChildProcess;
    expect(await stoppable(unseen, SHORT).stop()).toBe(false);
  });

  it("sends nothing to a program that has already ended, because its number may belong to another", async () => {
    const child = await program(`console.log("up"); process.exit(0);`);
    const { stop, kill } = stoppable(child);
    if (child.exitCode === null) await once(child, "close");
    const signals = spyOn(process, "kill");
    try {
      expect(await stop()).toBe(true);
      expect(kill()).toBe(true);
      expect(signals.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
    } finally { signals.mockRestore(); }
  });
});
