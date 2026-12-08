/**
 * @file src/cli/proof-command.ts
 * @description Registers `proof`: build a disposable sample wiki and prove,
 * with no credentials and no model calls, that a fact and its citation come
 * back through the same context-pack path agents use.
 */
import type { Command } from "commander";
import proofCommand, { type ProofCommandOptions } from "@atomicstrata/llmwiki-core/modules/commands/proof";
import { runExitCodeCommand } from "@atomicstrata/llmwiki-core/modules/cli/shared";

/** Add the options and action of the `proof` command. */
export function registerProofCommand(command: Command): void {
  command
    .option("--dir <path>", "Build the sample in this empty or new directory (default: a new temporary directory)")
    .option("--json", "Emit one JSON object instead of human output")
    .action(async (options: ProofCommandOptions) => runExitCodeCommand(() => proofCommand(options)));
}
