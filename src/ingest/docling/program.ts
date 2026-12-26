/**
 * @file src/ingest/docling/program.ts
 * @description Runs the `docling` program the user installed. llmwiki does not
 * install it or depend on it. It works on a private copy of the PDF in its own
 * temporary folder, which is removed afterwards, and OCR and remote services are
 * off. Docling itself downloads its models the first time it runs.
 */

import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { readCappedNoFollowBuffer } from "../../utils/confined-read.js";
import { withPrivateTempFolder } from "../../utils/private-temp-folder.js";
import { stoppable, type StoppableProgram } from "../../utils/process-tree.js";

const INPUT = "input.pdf";
const OUTPUT = "output.json";
const ARGUMENTS = [INPUT, "--from", "pdf", "--to", "json", "--no-ocr", "--image-export-mode", "placeholder",
  "--no-enable-remote-services", "--fail-on", "partial", "--quiet", "--output-file", OUTPUT];
/** Most of Docling's output that is read; a dense page takes about a third of a MiB. */
const MAX_OUTPUT_MIB = 200;
/** How much of the end of Docling's messages an error repeats. */
const MESSAGE_CHARS = 1000;
const NOT_INSTALLED = "Docling is not installed, or is not on your PATH. Install it with `uv tool install docling` or `pipx install docling`, then try again.";

/**
 * The environment for Docling. Its own temporary copy of the PDF goes into `folder`
 * too. PATH entries are made absolute, because a relative one would otherwise be
 * looked up from `folder` and could name another program.
 */
function environmentIn(folder: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: folder, TEMP: folder, TMP: folder };
  for (const name of Object.keys(env).filter((key) => key.toUpperCase() === "PATH")) {
    env[name] = env[name]!.split(path.delimiter).filter(Boolean).map((entry) => path.resolve(entry)).join(path.delimiter);
  }
  return env;
}

/** Run Docling in `folder` until it and everything it started have ended. @throws When it cannot start or reports a failure. */
async function runDocling(folder: string, hold: (program: StoppableProgram) => void): Promise<void> {
  const child = spawn("docling", ARGUMENTS,
    { cwd: folder, env: environmentIn(folder), detached: true, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  const program = stoppable(child);
  hold(program);
  try {
    await new Promise<void>((resolve, reject) => {
      let messages = "";
      child.stderr.setEncoding("utf8").on("data", (text: string) => { messages = (messages + text).slice(-MESSAGE_CHARS); });
      child.once("error", (error: NodeJS.ErrnoException) => reject(error.code === "ENOENT" ? new Error(NOT_INSTALLED) : error));
      child.once("close", (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`Docling could not read this PDF (${code === null ? `stopped by ${signal}` : `exit code ${code}`}): ${messages.trim()}`));
      });
    });
  } catch (error) {
    await program.stop();
    throw error;
  }
  // Something it started may still be there after Docling itself has ended, and could change the result.
  if (!await program.stop()) throw new Error("Something Docling started may still be running, so its result was not used.");
}

/**
 * Convert a PDF with Docling.
 * @returns Docling's JSON document, or an empty text when it wrote none.
 */
export function convertWithDocling(pdf: Uint8Array): Promise<string> {
  return withPrivateTempFolder("llmwiki-docling-", async (folder, hold) => {
    await writeFile(path.join(folder, INPUT), pdf, { mode: 0o600 });
    await runDocling(folder, hold);
    const output = await readCappedNoFollowBuffer(path.join(folder, OUTPUT), MAX_OUTPUT_MIB * 1024 * 1024);
    if (output.kind === "unavailable") throw new Error(`Docling's output is over ${MAX_OUTPUT_MIB} MiB, or is not a regular file.`);
    return output.kind === "ok" ? output.body.toString("utf8") : "";
  });
}
