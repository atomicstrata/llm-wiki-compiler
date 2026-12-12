/**
 * Viewer subprocess output remains observable after readiness. Separate stream
 * writes reproduce the pipe boundary that hid later startup lines in CI,
 * without a real subprocess, sleeps, or a dependency on machine load.
 */
import { afterEach, expect, it, spyOn } from "bun:test";
import * as childProcess from "node:child_process";
import { PassThrough } from "node:stream";
import { startViewerCLI } from "./fixtures/run-cli-server.js";

afterEach(() => { mockSpawn?.mockRestore(); });
let mockSpawn: ReturnType<typeof spyOn> | undefined;

/** A process-shaped stream fixture; no OS process is launched. */
function viewerProcess() {
  const child = new childProcess.ChildProcess();
  const stdout = new PassThrough();
  Object.defineProperties(child, {
    stdout: { value: stdout }, stderr: { value: new PassThrough() },
  });
  mockSpawn = spyOn(childProcess, "spawn").mockReturnValue(child);
  return { child, stdout };
}

it("retains startup output delivered after the readiness chunk", async () => {
  const { stdout } = viewerProcess();
  const pending = startViewerCLI([], process.cwd());
  stdout.write("Viewer ready at http://127.0.0.1:12345\n");
  const handle = await pending;
  expect(handle.stdout).not.toContain("allowed host");
  stdout.write("Also reachable at http://mymac.local:12345 (allowed host)\n");
  expect(handle.stdout).toContain("mymac.local:12345 (allowed host)");
});

it("waits for the complete readiness line when a port is split across chunks", async () => {
  const { stdout } = viewerProcess();
  const pending = startViewerCLI([], process.cwd());
  stdout.write("Viewer ready at http://127.0.0.1:12");
  stdout.write("345\n");
  expect((await pending).port).toBe(12345);
});

it("waits for later output split across chunks and removes its listener", async () => {
  const { stdout } = viewerProcess();
  const pending = startViewerCLI([], process.cwd());
  stdout.write("Viewer ready at http://127.0.0.1:12345\n");
  const handle = await pending;
  const originalListeners = stdout.listenerCount("data");
  const printed = handle.waitForStdout("mymac.local:12345 (allowed host)");
  expect(stdout.listenerCount("data")).toBe(originalListeners + 1);
  stdout.write("Also reachable at http://mymac.local:");
  stdout.write("12345 (allowed host)\n");
  await printed;
  expect(stdout.listenerCount("data")).toBe(originalListeners);
  await handle.waitForStdout("allowed host");
});

it("rejects an output wait when the process exits instead of leaving it pending", async () => {
  const { child, stdout } = viewerProcess();
  const pending = startViewerCLI([], process.cwd());
  stdout.write("Viewer ready at http://127.0.0.1:12345\n");
  const handle = await pending;
  const printed = handle.waitForStdout("missing line");
  const rejected = printed.catch((error: unknown) => error);
  child.emit("exit", 1, null);
  expect(await rejected).toBeInstanceOf(Error);
  expect(String(await rejected)).toMatch(/exited before stdout contained/);
});
