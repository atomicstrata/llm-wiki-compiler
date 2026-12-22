/**
 * Real-entrypoint interruption custody for a running Codex invocation.
 *
 * The test signals llmwiki itself—not the fake—and observes the process PID and
 * throwaway cwd captured at the literal Codex executable boundary.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { expectGone, killSurvivors, pollUntil, withinDeadline } from "./fixtures/bounded-wait.js";
import { useAimockLifecycle } from "./fixtures/aimock-helper.js";
import { installFakeCodex, type CapturedCodexCall, type FakeCodex } from "./fixtures/fake-codex.js";
import { CLI, CLI_RUNTIME_FLAGS } from "./fixtures/run-cli.js";

/** The test-only preload that simulates interrupt signals inside the CLI (Windows handler route). */
const SIMULATION_PRELOAD = path.join(import.meta.dirname, "fixtures", "simulated-interrupt-preload.ts");
const aimock = useAimockLifecycle("codex-agent-interrupt");
const fakes: FakeCodex[] = [];
const interruptionCases: Array<{ label: string; signals: NodeJS.Signals[] }> = [
  { label: "one SIGINT", signals: ["SIGINT"] },
  { label: "repeated SIGINT", signals: ["SIGINT", "SIGINT"] },
  { label: "one SIGTERM", signals: ["SIGTERM"] },
  { label: "repeated SIGTERM", signals: ["SIGTERM", "SIGTERM"] },
];

/** Poll `file` until it satisfies `isDone`, giving up at the deadline or as soon as llmwiki exits first. */
async function pollJournal(file: string, isDone: (text: string) => boolean, what: string, child: ChildProcess): Promise<void> {
  const abort = new AbortController();
  const onExit = (code: number | null) => abort.abort(new Error(`llmwiki exited (code ${code}) before ${what}`));
  child.once("exit", onExit);
  try {
    await pollUntil(() => readFile(file, "utf8").then(isDone, () => false), what, abort.signal);
  } finally {
    child.off("exit", onExit);
  }
}

/** Wait until the fake has captured its first real process-boundary call (bounded; gives up if the CLI exits first). */
async function waitForCall(fake: FakeCodex, child: ChildProcess): Promise<CapturedCodexCall> {
  await pollJournal(fake.readyPath, (text) => text === "ready\n", "the Codex fake to report ready", child);
  const [call] = await fake.calls();
  if (!call) throw new Error("Codex fake reported ready without a captured call");
  return call;
}

/** Wait, within a deadline, for the llmwiki parent to honor an interruption; resolves to its exit code. */
async function waitForExit(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
  const [code] = await withinDeadline(once(child, "exit"), "llmwiki to exit after the interruption");
  return code as number | null;
}

/** Deliver repeated interrupts only after cleanup has observably started. */
async function sendInterrupts(
  child: ChildProcess,
  fake: FakeCodex,
  signals: NodeJS.Signals[],
): Promise<void> {
  child.kill(signals[0]);
  await pollJournal(fake.signalPath, (text) => text.includes("SIGTERM\n"), "the fake to observe SIGTERM", child);
  for (const signal of signals.slice(1)) child.kill(signal);
}

/** How the interrupt reaches llmwiki: a real OS signal, or the handler simulation (see the preload fixture). */
type Delivery = "os-signal" | "simulated-handler";

/** The exit status llmwiki's own handlers use, as a shell would see it. */
const EXIT_STATUS: Record<string, number> = { SIGINT: 130, SIGTERM: 143 };

/** Where the simulation preload records the signals that actually reached llmwiki's handlers (removed with the fake). */
function receiptPathFor(fake: FakeCodex): string {
  return path.join(path.dirname(fake.readyPath), "interrupt-receipt");
}

/** Start the real built CLI against the fake Codex; the simulation preload is added only for that delivery. */
function startCli(cwd: string, fake: FakeCodex, delivery: Delivery, signals: NodeJS.Signals[]): ChildProcess {
  const preload = delivery === "simulated-handler" ? ["--preload", SIMULATION_PRELOAD] : [];
  return spawn(process.execPath, [...CLI_RUNTIME_FLAGS, ...preload, CLI, "compile", "--provider", "codex-agent"], {
    cwd,
    env: {
      ...process.env,
      PATH: `${fake.binDir}${path.delimiter}${process.env.PATH ?? ""}`,
      LLMWIKI_EMBEDDING_PROVIDER: "ollama",
      ...(delivery === "simulated-handler"
        ? {
          LLMWIKI_TEST_SIMULATED_INTERRUPT_READY: fake.readyPath,
          LLMWIKI_TEST_SIMULATED_INTERRUPT_SIGNALS: signals.join(","),
          LLMWIKI_TEST_SIMULATED_INTERRUPT_RECEIPT: receiptPathFor(fake),
        }
        : {}),
    },
    stdio: "ignore",
  });
}

/**
 * Interrupt llmwiki mid-Codex and assert its own handlers' outcome: exit status 130/143, the fake's pid gone (ESRCH)
 * and the invocation cwd removed, all observed after llmwiki has exited. Cleanup only signals what this case still
 * owns: the CLI through its live handle, and the fake's pid only if it was never seen gone.
 */
async function expectInterruptCleansUp(cwd: string, delivery: Delivery, signals: NodeJS.Signals[]): Promise<void> {
  const fake = await installFakeCodex({ hang: true, ignoreTerm: true });
  fakes.push(fake);
  const child = startCli(cwd, fake, delivery, signals);
  const observedGone = new Set<number>();
  let call: CapturedCodexCall | undefined;
  try {
    call = await waitForCall(fake, child);
    const exited = waitForExit(child);
    exited.catch(() => undefined); // a failure below must not leave this rejection unhandled; it is awaited again after
    if (delivery === "os-signal") await sendInterrupts(child, fake, signals);
    expect(await exited).toBe(EXIT_STATUS[signals[0]]);
    if (delivery === "simulated-handler") {
      // Exactly the configured sequence reached the handlers, in order (a dropped or reordered emit fails here).
      expect(await readFile(receiptPathFor(fake), "utf8")).toBe(signals.map((signal) => `${signal}\n`).join(""));
    }
    await expectGone([call.pid], observedGone);
    await expect(access(call.cwd)).rejects.toThrow();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await waitForExit(child).catch(() => undefined); // settle the exit wait (and its deadline timer) before moving on
    if (call) await killSurvivors([call.pid], observedGone);
    if (call) await rm(call.cwd, { recursive: true, force: true });
  }
}

afterEach(async () => {
  await Promise.all(fakes.splice(0).map((fake) => fake.cleanup()));
});

/** Room for every bounded wait (ready, exit, gone, survivor kill) so cleanup fits under bare `bun test`. */
const CASE_TIMEOUT_MS = 90_000;

describe("codex-agent parent interruption", () => {
  // Real OS signals: POSIX only, where `child.kill` delivers them to llmwiki's handlers.
  it.if(process.platform !== "win32").each(interruptionCases)(
    "terminates the active Codex tree and removes its cwd after $label",
    async ({ signals }) => {
      const cwd = await aimock.makeWorkspace("# Source\n\nInterrupt the compile.\n");
      await expectInterruptCleansUp(cwd, "os-signal", signals);
    },
    CASE_TIMEOUT_MS,
  );

  // HANDLER SIMULATION, not keyboard or OS delivery: Windows cannot deliver these signals to a Node/Bun child
  // (`child.kill` is abrupt), so the preload emits them on the real CLI process after the fake is ready. It runs on
  // every host, so the Windows route is also exercised where real signals exist.
  it.each(interruptionCases)(
    "(handler simulation) terminates the active Codex tree and removes its cwd after $label",
    async ({ signals }) => {
      const cwd = await aimock.makeWorkspace("# Source\n\nInterrupt the compile.\n");
      await expectInterruptCleansUp(cwd, "simulated-handler", signals);
    },
    CASE_TIMEOUT_MS,
  );
});
