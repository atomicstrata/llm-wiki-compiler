/**
 * Commander action for `llmwiki compile`.
 * Checks that sources exist, then delegates to the compilation orchestrator
 * to process all new and changed source files into wiki pages. Also serves
 * `compile --report <runId>`: one read-only page of a batch run's report, and
 * `compile --dry-run`: the next compile's plan, with no model call and no write.
 */

import type { BatchRunOptions } from "../compiler/batch/contracts.js";
import { readReport } from "../compiler/batch/report.js";
import { compileDryRun } from "../compiler/compile-dry-run.js";
import { compile } from "../compiler/index.js";
import { locationExistsSync } from "../storage/disk-locations.js";
import * as output from "../utils/output.js";
import { SOURCES_DIR } from "../utils/constants.js";
import type { CompileOptions } from "../utils/types.js";

/**
 * Run the compile command from the current working directory.
 * Exits early if no sources directory exists yet.
 * @param options - Optional behaviour overrides forwarded from the CLI flag set.
 */
export default async function compileCommand(options: CompileOptions & BatchRunOptions = {}): Promise<void> {
  if (!locationExistsSync(SOURCES_DIR)) {
    output.status(
      "!",
      output.warn('No sources found. Run `llmwiki ingest <url>` first.'),
    );
    return;
  }

  await compile(process.cwd(), options);
}

/**
 * Print one page of batch run `runId`'s report (of the project in the current
 * directory) as JSON on stdout; continue with the printed `cursor`.
 * @param runId - The run id a batch compile printed.
 * @param cursor - The cursor of the previous page, if any.
 */
export async function compileReportCommand(runId: string, cursor?: string): Promise<void> {
  console.log(JSON.stringify(await readReport(process.cwd(), runId, cursor), null, 2));
}

/**
 * Print the next compile's plan (of the project in the current directory) as
 * JSON on stdout: no model call, no provider check, no page, state, candidate
 * or run-store write (see `compiler/compile-dry-run.ts`).
 * @param options - The compile options the plan is for (rebuild selection, review, instructions, embeddings).
 */
export async function compileDryRunCommand(options: CompileOptions = {}): Promise<void> {
  console.log(JSON.stringify(await compileDryRun(process.cwd(), options), null, 2));
}
