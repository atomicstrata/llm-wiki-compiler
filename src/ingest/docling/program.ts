/**
 * @file src/ingest/docling/program.ts
 * @description Runs the `docling` program the user installed. llmwiki does not
 * install it or depend on it. It works on a private copy of the PDF in its own
 * temporary folder, which is removed afterwards, and OCR and remote services are
 * off. Docling itself downloads its models the first time it runs.
 */

import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { withPrivateTempFolder } from "../../utils/private-temp-folder.js";

const INPUT = "input.pdf";
const OUTPUT = "output.json";
const ARGUMENTS = [INPUT, "--from", "pdf", "--to", "json", "--no-ocr", "--image-export-mode", "placeholder",
  "--no-enable-remote-services", "--fail-on", "partial", "--quiet", "--output-file", OUTPUT];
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

/** Run Docling in `folder` until it ends. @throws When it cannot start or reports a failure. */
function runDocling(folder: string, interrupted: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("docling", ARGUMENTS,
      { cwd: folder, env: environmentIn(folder), signal: interrupted, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let messages = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => { messages = (messages + text).slice(-MESSAGE_CHARS); });
    child.once("error", (error: NodeJS.ErrnoException) => reject(error.code === "ENOENT" ? new Error(NOT_INSTALLED) : error));
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Docling could not read this PDF (${code === null ? `stopped by ${signal}` : `exit code ${code}`}): ${messages.trim()}`));
    });
  });
}

/**
 * Convert a PDF with Docling.
 * @returns Docling's JSON document, or an empty text when it wrote none.
 */
export function convertWithDocling(pdf: Uint8Array): Promise<string> {
  return withPrivateTempFolder("llmwiki-docling-", async (folder, interrupted) => {
    await writeFile(path.join(folder, INPUT), pdf, { mode: 0o600 });
    await runDocling(folder, interrupted);
    return await readFile(path.join(folder, OUTPUT), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
  });
}
