/**
 * Process-boundary fake for Codex CLI provider tests.
 *
 * Installs an executable named exactly `codex` in a temporary PATH directory.
 * The executable records argv, cwd, stdin, schema, and its complete environment
 * before returning configured last-message output. This keeps tests faithful to
 * the real spawn boundary without adding a production-only binary override.
 *
 * Like real Codex, it rejects an output schema that is not strict (an object
 * without `additionalProperties: false`, or a property missing from
 * `required`) with exit code 1 and an `invalid_json_schema` diagnostic, so a
 * provider that forwards a non-strict schema fails here as it does live (#266).
 *
 * The provider deliberately starts Codex with an environment allowlist, so the
 * fake (and its optional descendant) cannot inherit a run's `NODE_OPTIONS`
 * preloads. When a qualification run configures the child guard bootstrap
 * (see `child-guard-bootstrap.ts`), both generated programs install that run's
 * offline guard before any of their own work. Unconfigured, they are unchanged.
 */

import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { childGuardPrologue, readChildGuardConfig, type ChildGuardConfig } from "./child-guard-bootstrap.js";
import { removeDirectoryBounded } from "./bounded-wait.js";
import { placeCompiledLauncher } from "./fake-codex-launcher.js";

/**
 * A hanging fake (and its descendant) exits by itself after this long, so a case that fails before it can kill them
 * leaves nothing behind without anyone signalling a pid that may have been reused. It must outlast the longest test
 * budget that uses a hanging fake, so it never preempts the production timeout a test is proving.
 */
export const HANG_SAFETY_EXIT_MS = 180_000;

/** Pause between reads of a child-owned journal while waiting for it to change. */
const JOURNAL_POLL_INTERVAL_MS = 2;
const pauseCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

/**
 * Pause this thread without a timer. Suites drive the provider's own timeouts
 * with `vi.useFakeTimers()` while waiting on the journal, and Bun fakes every
 * timer (`setTimeout`, `Bun.sleep`, `node:timers/promises`), so a timer-based
 * pause would never elapse. The journal's writer is another process, so
 * blocking here does not hold it back.
 */
function pauseBetweenReads(): void {
  Atomics.wait(pauseCell, 0, 0, JOURNAL_POLL_INTERVAL_MS);
}

/** Behavior configured into one fake Codex executable. */
export interface FakeCodexOptions {
  toolOutput?: unknown;
  rawToolOutput?: string;
  textOutput?: string;
  stderr?: string;
  stdoutBytes?: number;
  jsonStdoutBytes?: number;
  exitCode?: number;
  hang?: boolean;
  ignoreTerm?: boolean;
  forkDescendant?: boolean;
  omitOutput?: boolean;
  /**
   * Also install a compiled `codex.exe` beside the extensionless source, which runs that source. Defaults to true
   * on Windows (the only way to start the fake there without a shell) and false elsewhere; a build failure rejects.
   */
  compiledLauncher?: boolean;
}

/** One invocation captured by the fake executable. */
export interface CapturedCodexCall {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  pid: number;
  prompt: string;
  schema: unknown | null;
}

/** Installed fake plus helpers for reading its journal and cleaning it up. */
export interface FakeCodex {
  binDir: string;
  capturePath: string;
  readyPath: string;
  signalPath: string;
  /** Holds the forked descendant's pid (written before `readyPath`) when `forkDescendant` is set. */
  descendantPidPath: string;
  calls(): Promise<CapturedCodexCall[]>;
  ready(): Promise<void>;
  waitForSignal(signal: NodeJS.Signals): Promise<void>;
  cleanup(): Promise<void>;
}

/** Read changing fixture state without treating a missing journal as an error. */
async function fileContains(filePath: string, expected: string): Promise<boolean> {
  try {
    return (await readFile(filePath, "utf8")).includes(expected);
  } catch {
    return false;
  }
}

/**
 * Resolve once a child-owned journal records expected state, without clock
 * assumptions: there is no deadline, only a pause between reads. Re-reading
 * back to back read the journal tens of thousands of times per suite while the
 * child was still starting up; the pause leaves the wait unbounded and the
 * observed state unchanged.
 */
async function waitForFileContent(filePath: string, expected: string): Promise<void> {
  while (!(await fileContains(filePath, expected))) {
    pauseBetweenReads();
  }
}

/** Serialize a value for embedding in the generated CommonJS fixture. */
function literal(value: unknown): string {
  return JSON.stringify(value);
}

/** JavaScript expression yielding the fake's structured final-message bytes. */
function structuredOutputExpression(options: FakeCodexOptions): string {
  if (options.rawToolOutput !== undefined) return literal(options.rawToolOutput);
  return `JSON.stringify(${literal(options.toolOutput ?? { value: "ok" })})`;
}

/** Journal paths the generated fixture writes. */
interface FixturePaths {
  capturePath: string;
  readyPath: string;
  signalPath: string;
  descendantPidPath: string;
}

/** Program text of the optional descendant, guarded like the fake itself when configured. */
function descendantSource(guard: ChildGuardConfig | undefined): string {
  return childGuardPrologue(guard, "descendant")
    + `process.on("SIGTERM", () => {}); process.send("ready"); setTimeout(() => process.exit(0), ${HANG_SAFETY_EXIT_MS});`;
}

/** Build the fixture script body from immutable test configuration. */
function fixtureSource(
  { capturePath, readyPath, signalPath, descendantPidPath }: FixturePaths,
  options: FakeCodexOptions,
  guard: ChildGuardConfig | undefined,
): string {
  const structuredOutput = structuredOutputExpression(options);
  return `#!/usr/bin/env node
${childGuardPrologue(guard, "fake")}const fs = require("node:fs");
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
const after = (flag) => { const i = args.indexOf(flag); return i < 0 ? null : args[i + 1]; };
function strictSchemaProblem(node, at) {
  if (!node || typeof node !== "object") return null;
  if (node.properties && typeof node.properties === "object") {
    if (node.additionalProperties !== false) return at + ": additionalProperties must be false";
    const required = Array.isArray(node.required) ? node.required : [];
    for (const name of Object.keys(node.properties)) {
      if (!required.includes(name)) return at + "." + name + ": must be required";
      const inner = strictSchemaProblem(node.properties[name], at + "." + name);
      if (inner) return inner;
    }
  }
  if (node.items) { const inner = strictSchemaProblem(node.items, at + "[]"); if (inner) return inner; }
  for (const branch of Array.isArray(node.anyOf) ? node.anyOf : []) {
    const inner = strictSchemaProblem(branch, at + "|");
    if (inner) return inner;
  }
  return null;
}
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { prompt += chunk; });
process.stdin.on("end", () => {
  const schemaPath = after("--output-schema");
  const outputPath = after("--output-last-message");
  const schema = schemaPath ? JSON.parse(fs.readFileSync(schemaPath, "utf8")) : null;
  fs.appendFileSync(${literal(capturePath)}, JSON.stringify({
    args, cwd: process.cwd(), env: process.env, pid: process.pid, prompt, schema,
  }) + "\\n");
  const problem = strictSchemaProblem(schema, "$");
  if (problem) {
    process.stderr.write("invalid_json_schema: " + problem + "\\n");
    process.exit(1);
  }
  if (${literal(options.hang === true)}) {
    const markReady = () => fs.writeFileSync(${literal(readyPath)}, "ready\\n");
    process.on("SIGTERM", () => {
      fs.appendFileSync(${literal(signalPath)}, "SIGTERM\\n");
      if (!${literal(options.ignoreTerm === true)}) process.exit(143);
    });
    if (${literal(options.forkDescendant === true)}) {
      const descendant = spawn(process.execPath, ["-e", ${literal(descendantSource(guard))}], { stdio: ["inherit", "inherit", "inherit", "ipc"] });
      fs.writeFileSync(${literal(descendantPidPath)}, String(descendant.pid));
      descendant.once("message", markReady);
    } else {
      markReady();
    }
    setTimeout(() => process.exit(0), ${HANG_SAFETY_EXIT_MS});
    return;
  }
  fs.writeFileSync(${literal(readyPath)}, "ready\\n");
  if (${literal(options.stderr ?? "")}) process.stderr.write(${literal(options.stderr ?? "")});
  const value = schemaPath
    ? ${structuredOutput}
    : ${literal(options.textOutput ?? "Codex response")};
  const stdoutBytes = ${literal(options.stdoutBytes ?? 0)}
    + (args.includes("--json") ? ${literal(options.jsonStdoutBytes ?? 0)} : 0);
  if (stdoutBytes > 0) process.stdout.write("x".repeat(stdoutBytes));
  if (outputPath && !${literal(options.omitOutput === true)}) {
    fs.writeFileSync(outputPath, value, { mode: 0o600 });
  }
  if (stdoutBytes === 0 && args.includes("--json")) {
    process.stdout.write('{"type":"turn.completed"}\\n');
  } else if (stdoutBytes === 0) {
    process.stdout.write(value);
  }
  process.exit(${literal(options.exitCode ?? 0)});
});
`;
}

/** Install a configured fake `codex` binary in an isolated directory. */
export async function installFakeCodex(options: FakeCodexOptions = {}): Promise<FakeCodex> {
  // Validate a configured guard before creating anything, so a bad configuration fails closed.
  const guard = readChildGuardConfig();
  const root = await mkdtemp(path.join(tmpdir(), "llmwiki-fake-codex-"));
  const binDir = path.join(root, "bin");
  const capturePath = path.join(root, "calls.jsonl");
  const readyPath = path.join(root, "ready");
  const descendantPidPath = path.join(root, "descendant-pid");
  const signalPath = path.join(root, "signals.log");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(binDir));
  const binaryPath = path.join(binDir, "codex");
  await writeFile(binaryPath, fixtureSource({ capturePath, readyPath, signalPath, descendantPidPath }, options, guard), "utf8");
  await chmod(binaryPath, 0o755);
  if (options.compiledLauncher ?? process.platform === "win32") {
    // Fail closed: no launcher means no fake, never a fallback to whatever `codex` the PATH might offer.
    await placeCompiledLauncher(binDir).catch(async (error: unknown) => { await removeDirectoryBounded(root); throw error; });
  }
  return {
    binDir,
    capturePath,
    readyPath,
    descendantPidPath,
    signalPath,
    async calls() {
      try {
        const content = await readFile(capturePath, "utf8");
        return content.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    },
    ready: () => waitForFileContent(readyPath, "ready\n"),
    waitForSignal: (signal) => waitForFileContent(signalPath, `${signal}\n`),
    // Holds a copy of the launcher, which Windows can keep busy for a moment after it exits.
    cleanup: () => removeDirectoryBounded(root),
  };
}
