/**
 * @file src/cli/attest-command.ts
 * @description Registers `attest`: record a caller's attestation that an
 * authored concept page was written from exact source versions, so the page
 * takes part in source freshness without a model compile.
 */

import type { Command } from "commander";
import { attestCommand } from "@atomicstrata/llmwiki-core/modules/commands/attest";

/** Collect a repeatable option into an array. */
function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

/** Add the options and action of the `attest` command. */
export function registerAttestCommand(command: Command): void {
  command
    .requiredOption("--page-hash <sha256>", "SHA-256 of the authored page file")
    .requiredOption("--source <file=sha256>", "A source file and the SHA-256 the page was written from (repeatable)", collect, [])
    .option("--attested-by <label>", "Who or what is attesting")
    .option("--json", "Print the recorded attestation as JSON")
    .action(async (page: string, options: { pageHash: string; source: string[]; attestedBy?: string; json?: boolean }) => {
      try {
        process.exit(await attestCommand(page, options));
      } catch (err) {
        console.error(`\x1b[31mError:\x1b[0m ${err instanceof Error ? err.message : err}`);
        process.exit(1);
      }
    });
}
