/**
 * @file test/fake-codex-launcher.test.ts
 * @description The compiled `codex.exe` launcher that lets the fake Codex start on Windows without a shell. The
 * launcher is forced here (`compiledLauncher: true`) and started directly, so every host proves the same contract:
 * it runs the adjacent extensionless fixture with the real arguments, working directory and stdin; it runs the
 * fixture's guarded descendant with an IPC channel; the offline guard prologue loads inside it; the extensionless
 * source other tests read is unchanged; and a launcher that cannot be built or does not identify itself rejects
 * (nothing falls back to a PATH `codex`). Not a Windows runner.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { restoreEnv, stubEnv } from "./stubs.js";
import { CHILD_GUARD_ENV } from "./fixtures/child-guard-bootstrap.js";
import { installFakeCodex, type FakeCodex, type FakeCodexOptions } from "./fixtures/fake-codex.js";
import { expectGone, killTreeOnce, pollUntil, withinDeadline } from "./fixtures/bounded-wait.js";
import { buildCompiledLauncher, ensureCompiledLauncher } from "./fixtures/fake-codex-launcher.js";

const fakes: FakeCodex[] = [];
const scratch: string[] = [];
afterEach(async () => {
  restoreEnv();
  await Promise.all(fakes.splice(0).map((fake) => fake.cleanup()));
  await Promise.all(scratch.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function scratchDirectory(): Promise<string> {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "llmwiki-launcher-test-")));
  scratch.push(directory);
  return directory;
}

async function installed(options: FakeCodexOptions = {}): Promise<FakeCodex> {
  const fake = await installFakeCodex({ compiledLauncher: true, ...options });
  fakes.push(fake);
  return fake;
}

/** Run the compiled launcher to completion with `stdin`, returning its exit code, output and pid. */
async function runLauncher(fake: FakeCodex, args: string[], cwd: string, stdin: string) {
  const child = spawn(path.join(fake.binDir, "codex.exe"), args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const failed = new Promise<never>((_, reject) => {
    child.once("error", reject); // a launcher that cannot even start must fail the case, not hang it
    child.stdin.once("error", reject);
  });
  child.stdin.end(stdin);
  const code = await Promise.race([new Promise<number | null>((resolve) => child.once("close", resolve)), failed]);
  return { code, stdout, stderr, pid: child.pid };
}

/** Resolve once the launcher child has actually been created (rejects with the spawn error otherwise). */
function spawned(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
}

/** Wait for the fake's ready journal, failing at once if the launcher errors or exits first. */
async function waitForReady(fake: FakeCodex, child: ChildProcess): Promise<void> {
  const abort = new AbortController();
  const onExit = (code: number | null) => abort.abort(new Error(`launcher exited (code ${code}) before the fake was ready`));
  const onError = (error: Error) => abort.abort(error);
  child.once("exit", onExit);
  child.once("error", onError);
  try {
    const journalHasReady = () => readFile(fake.readyPath, "utf8").then((text) => text === "ready\n", () => false);
    await pollUntil(journalHasReady, "the fake to report ready", abort.signal);
  } finally {
    child.off("exit", onExit);
    child.off("error", onError);
  }
}

/** Pids the guard census recorded for this case's own fake and descendant (empty when it was never written). */
async function censusPids(census: string): Promise<number[]> {
  const text = await readFile(census, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { pid: number }).pid);
}

/**
 * Tear down only what this case started. The launcher is killed through its own live handle (an unreaped pid cannot
 * have been reused) and only if it is still running; it is then awaited within a deadline. The census pids are never
 * signalled: they must already be gone with the launcher's tree, checked by ESRCH, and a survivor fails the case
 * (the hanging fake exits by itself after a safety deadline, so nothing outlives the run either way).
 */
async function terminateOwned(child: ChildProcess, census: string): Promise<void> {
  const running = child.exitCode === null && child.signalCode === null;
  const reaped: Promise<unknown> = running ? once(child, "exit") : Promise.resolve();
  if (running) await killTreeOnce(child.pid!);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); // tree kill did not reach it
  await withinDeadline(reaped, "the launcher to be reaped");
  await expectGone([...new Set([child.pid!, ...(await censusPids(census))])], new Set());
}

/** Room for every bounded wait of the descendant case (ready, tree kill, reap, gone), so cleanup fits under bare `bun test`. */
const LAUNCHER_CASE_TIMEOUT_MS = 75_000;

describe("the compiled fake codex launcher", () => {
  it("runs the adjacent fixture with the real arguments, working directory and stdin", async () => {
    const fake = await installed();
    const work = await scratchDirectory();
    const out = path.join(work, "last-message.txt");
    const result = await runLauncher(fake, ["exec", "--output-last-message", out], work, "the prompt");
    expect(result.code).toBe(0);
    expect(await readFile(out, "utf8")).toBe("Codex response");
    const [call] = await fake.calls();
    expect(call).toMatchObject({ args: ["exec", "--output-last-message", out], cwd: work, prompt: "the prompt", pid: result.pid });
  });

  it("propagates the fixture's exit code and stderr (a non-strict schema is refused as the real tool does)", async () => {
    const fake = await installed();
    const work = await scratchDirectory();
    const schema = path.join(work, "schema.json");
    await writeFile(schema, JSON.stringify({ type: "object", properties: { a: { type: "string" } } }));
    const result = await runLauncher(fake, ["exec", "--output-schema", schema], work, "p");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("invalid_json_schema");
  });

  it("keeps the extensionless fixture source beside the launcher, unchanged for the bootstrap tests", async () => {
    const fake = await installed();
    const source = await readFile(path.join(fake.binDir, "codex"), "utf8");
    expect(source.startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect((await stat(path.join(fake.binDir, "codex.exe"))).size).toBeGreaterThan(0);
  });

  it("builds once per process and reuses that launcher for every case", async () => {
    const first = await ensureCompiledLauncher();
    expect(await ensureCompiledLauncher()).toBe(first);
    const [one, two] = [await installed(), await installed()];
    expect(one.binDir).not.toBe(two.binDir);
  });
});

describe("the launcher with the repository's offline guard configured", () => {
  it("loads the guard in the fake and in its descendant, over an IPC channel, and leaves nothing running", async () => {
    const work = await scratchDirectory();
    const guard = path.join(work, "guard.mjs");
    await writeFile(guard, 'globalThis[Symbol.for("llmwiki.offline-guard")] = true;\n');
    const census = path.join(work, "census.jsonl");
    stubEnv(CHILD_GUARD_ENV.url, `file://${guard.startsWith("/") ? "" : "/"}${guard.split(path.sep).join("/")}`);
    stubEnv(CHILD_GUARD_ENV.log, path.join(work, "guard.jsonl"));
    stubEnv(CHILD_GUARD_ENV.denyExec, process.execPath);
    stubEnv(CHILD_GUARD_ENV.census, census);
    const fake = await installed({ hang: true, forkDescendant: true });
    const child = spawn(path.join(fake.binDir, "codex.exe"), ["exec"], { cwd: work, stdio: ["pipe", "ignore", "ignore"], detached: process.platform !== "win32" });
    try {
      await spawned(child);
      child.stdin.on("error", () => {}); // the launcher may die first; waitForReady reports that, not an EPIPE
      child.stdin.end("prompt");
      await waitForReady(fake, child); // written only after the descendant reported "ready" over its IPC channel
      const entries = (await readFile(census, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { pid: number; role: string });
      expect(entries.map((entry) => entry.role).sort()).toEqual(["descendant", "fake"]);
      expect(entries.find((entry) => entry.role === "fake")?.pid).toBe(child.pid);
      expect(new Set(entries.map((entry) => entry.pid)).size).toBe(2);
    } finally {
      if (child.pid !== undefined) await terminateOwned(child, census);
    }
  }, LAUNCHER_CASE_TIMEOUT_MS);
});

describe("waiting for the fake to be ready", () => {
  it("rejects at once when the launcher exits first, and when it cannot start at all", async () => {
    const work = await scratchDirectory();
    const fake = await installed();
    const never = { ...fake, readyPath: path.join(work, "never-written") };
    const exiting = spawn(path.join(fake.binDir, "codex.exe"), ["exec"], { cwd: work, stdio: ["pipe", "ignore", "ignore"] });
    exiting.stdin.on("error", () => {});
    exiting.stdin.end("prompt");
    await expect(waitForReady(never, exiting)).rejects.toThrow(/launcher exited .* before the fake was ready/);
    const missing = spawn(path.join(work, "no-such-launcher"), [], { stdio: "ignore" });
    await expect(spawned(missing)).rejects.toMatchObject({ code: "ENOENT" }); // the code, not a message that varies by platform
    await expect(runLauncher({ ...fake, binDir: work }, [], work, "")).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("a launcher that cannot be built is never silently replaced", () => {
  it("rejects when the compiler fails", async () => {
    const work = await scratchDirectory();
    await expect(buildCompiledLauncher(work, async () => { throw new Error("no compiler here"); })).rejects.toThrow(/build failed: .*no compiler here/);
  });

  it("rejects when the compiler produces no executable", async () => {
    const work = await scratchDirectory();
    await expect(buildCompiledLauncher(work, async () => {})).rejects.toThrow(/produced no executable/);
  });

  it("rejects an executable that is not the launcher (it must identify itself)", async () => {
    const work = await scratchDirectory();
    await expect(buildCompiledLauncher(work, (_source, output) => copyFile(process.execPath, output))).rejects.toThrow(/did not identify itself/);
  });
});
