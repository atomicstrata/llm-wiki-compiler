/**
 * @file Registers `ingest`: add a URL or local file to sources/.
 */

import { Option, type Command } from "commander";
import ingestCommand from "@atomicstrata/llmwiki-core/modules/commands/ingest";
import { setVerbose } from "@atomicstrata/llmwiki-core/modules/utils/output";
import { verboseEnabled } from "./verbose.js";

/** Add the options and action of the `ingest` command. */
export function registerIngestCommand(command: Command): void {
  command
    .option("--verbose", "Print detailed progress (or set LLMWIKI_VERBOSE=1)")
    .option("--allow-private-origin <origin>", "Trust this exact private web origin (repeatable)",
      (origin: string, previous: string[]) => [...previous, origin], [])
    .option("--keep-original", "Keep an exact copy of a local file under originals/")
    .addOption(new Option("--pdf-reader <program>", "Read a local PDF with a program you installed, to keep its tables").choices(["docling"]))
    .action(async (source: string, options: { verbose?: boolean; allowPrivateOrigin?: string[]; keepOriginal?: boolean; pdfReader?: "docling" }) => {
      try {
        setVerbose(verboseEnabled(options.verbose));
        await ingestCommand(source, options.allowPrivateOrigin, { keepOriginal: options.keepOriginal, pdfReader: options.pdfReader });
      } catch (err) {
        console.error(`\x1b[31mError:\x1b[0m ${err instanceof Error ? err.message : err}`);
        process.exit(1);
      }
    });
}
