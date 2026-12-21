/**
 * @file test/fixtures/fake-codex-launcher.ts
 * @description A genuine local `codex.exe` for the fake Codex on Windows.
 *
 * Windows can only start an `.exe` without a shell, so the extensionless `#!` fixture cannot be the program there.
 * This builds, ONCE per process, a tiny standalone executable (`bun build --compile`, no download, no shell) whose
 * only job is to run the fixture source that sits beside it as `codex`: the fixture stays one extensionless
 * source for POSIX and for the bootstrap tests, and the executable is hard-linked (or copied) into each case's
 * private bin directory. It reproduces the fixture's process contract: `process.argv.slice(2)` are the arguments,
 * stdin/stdout/stderr are inherited, and the fixture's optional descendant, which it starts as
 * `<process.execPath> -e <source>` with an IPC channel, is run by this same executable in a descendant mode.
 *
 * It can only run the file named `codex` next to itself, never a PATH lookup, and a build that fails or does not
 * produce a launcher that identifies itself rejects: nothing falls back to another `codex`.
 */
import { execFile } from "node:child_process";
import { copyFile, link, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { removeDirectoryBounded } from "./bounded-wait.js";

const run = promisify(execFile);

/** The argument that makes the launcher identify itself and exit, proving what was built. */
const SELF_CHECK_ARGUMENT = "--llmwiki-fake-codex-launcher-check";
const SELF_CHECK_OUTPUT = "llmwiki-fake-codex-launcher\n";
const BUILD_TIMEOUT_MS = 120_000;

/** The launcher program: self-check, descendant mode, or the adjacent fixture source. */
const LAUNCHER_SOURCE = `const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const args = process.argv.slice(2);
if (args[0] === ${JSON.stringify(SELF_CHECK_ARGUMENT)}) {
  process.stdout.write(${JSON.stringify(SELF_CHECK_OUTPUT)});
  process.exit(0);
}
const load = createRequire(process.execPath);
if (args[0] === "-e" && typeof args[1] === "string") {
  new Function("require", "process", args[1])(load, process);
} else {
  const source = fs.readFileSync(path.join(path.dirname(process.execPath), "codex"), "utf8").replace(/^#![^\\n]*\\n/, "\\n");
  new Function("require", "process", source)(load, process);
}
`;

/** Compiles `source` into the executable `output`; the default runs this process own Bun. */
type Compile = (source: string, output: string, workDirectory: string) => Promise<void>;

const compileWithBun: Compile = async (source, output, workDirectory) => {
  if (process.versions.bun === undefined) throw new Error("the fake codex launcher can only be built under Bun");
  await run(process.execPath, ["build", "--compile", source, "--outfile", output], { cwd: workDirectory, timeout: BUILD_TIMEOUT_MS });
};

/**
 * Compile the launcher into `workDirectory` and prove it is the launcher.
 *
 * @param workDirectory - An existing directory to build in.
 * @param compile - The compiler (this process under Bun unless a test injects one).
 * @returns The absolute path of the verified launcher executable.
 * @throws When the build fails, produces no executable, or the executable does not identify itself.
 */
export async function buildCompiledLauncher(workDirectory: string, compile: Compile = compileWithBun): Promise<string> {
  const source = path.join(workDirectory, "launcher.js");
  const output = path.join(workDirectory, process.platform === "win32" ? "launcher.exe" : "launcher");
  await writeFile(source, LAUNCHER_SOURCE, "utf8");
  try {
    await compile(source, output, workDirectory);
  } catch (error) {
    throw new Error(`fake codex launcher build failed: ${(error as { stderr?: string }).stderr ?? String(error)}`);
  }
  if (!(await stat(output).then((info) => info.isFile() && info.size > 0, () => false))) {
    throw new Error("fake codex launcher build produced no executable");
  }
  const identified = await run(output, [SELF_CHECK_ARGUMENT], { timeout: BUILD_TIMEOUT_MS }).then((result) => result.stdout, () => "");
  if (identified !== SELF_CHECK_OUTPUT) throw new Error("the built fake codex launcher did not identify itself");
  return output;
}

let compiled: { directory: string; launcher: Promise<string> } | undefined;

/**
 * The launcher: built on first use and reused by every case until `disposeCompiledLauncher` runs (the suite
 * preload does so after each test file; `bun test` never emits the process `exit` event, so no handler could).
 */
export function ensureCompiledLauncher(): Promise<string> {
  if (compiled) return compiled.launcher;
  const entry = { directory: "", launcher: Promise.resolve("") };
  entry.launcher = (async () => {
    entry.directory = await mkdtemp(path.join(tmpdir(), "llmwiki-fake-codex-launcher-"));
    try {
      return await buildCompiledLauncher(entry.directory);
    } catch (error) {
      compiled = undefined;
      await rm(entry.directory, { recursive: true, force: true });
      throw error;
    }
  })();
  compiled = entry;
  return entry.launcher;
}

/** Remove the cached launcher (and forget it) so a later case builds a fresh one; a no-op when none was built. */
export async function disposeCompiledLauncher(): Promise<void> {
  const entry = compiled;
  compiled = undefined;
  if (!entry) return;
  await entry.launcher.catch(() => undefined);
  if (entry.directory) await removeDirectoryBounded(entry.directory);
}

/**
 * Put the launcher into one case's private `binDir` as `codex.exe`: a hard link where the volume allows it (the
 * executable is tens of megabytes), a copy otherwise. Removing the case's directory removes only that name.
 */
export async function placeCompiledLauncher(binDirectory: string): Promise<string> {
  const launcher = await ensureCompiledLauncher();
  await mkdir(binDirectory, { recursive: true });
  const target = path.join(binDirectory, "codex.exe");
  await link(launcher, target).catch(() => copyFile(launcher, target));
  return target;
}
