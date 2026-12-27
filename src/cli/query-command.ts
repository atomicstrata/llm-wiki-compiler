/**
 * @file Registers `query`: ask a question against the wiki.
 */

import type { Command } from "commander";
import queryCommand, {
  assertQueryPageLimit,
  assertQuerySaveOptions,
  resolveQueryPageLimit,
} from "@atomicstrata/llmwiki-core/modules/commands/query";
import { addProviderOption, applyProviderOption, type ProviderOption } from "@atomicstrata/llmwiki-core/modules/cli/provider-option";
import { applyLanguageOption } from "@atomicstrata/llmwiki-core/modules/utils/output-language";
import { setVerbose } from "@atomicstrata/llmwiki-core/modules/utils/output";
import { verboseEnabled } from "./verbose.js";
import { requireProvider } from "./require-provider.js";

/** The options commander hands the `query` action; `pages` is still text. */
type QueryCliOptions = ProviderOption & {
  save?: boolean; review?: boolean; debug?: boolean; lang?: string; verbose?: boolean; pages?: string;
};

/** The page limit for this run: `--pages` when given, else the setting or default. */
function cliPageLimit(pages: string | undefined): number {
  return pages === undefined ? resolveQueryPageLimit() : assertQueryPageLimit(Number(pages), "--pages");
}

/** Add the options and action of the `query` command. */
export function registerQueryCommand(command: Command): void {
  addProviderOption(command)
    .option("--save", "Save the answer as a wiki page")
    .option("--pages <n>", "Most wiki pages to read, 1-50 (default 5, or LLMWIKI_QUERY_PAGE_LIMIT)")
    .option("--review", "Stage the answer for review instead of publishing (requires --save)")
    .option("--debug", "Print which pages and chunks were selected and their scores")
    .option(
      "--lang <code>",
      "Target language for the answer (e.g. \"Chinese\", \"ja\", \"zh-CN\"). Equivalent to setting LLMWIKI_OUTPUT_LANG.",
    )
    .option("--verbose", "Print detailed progress (or set LLMWIKI_VERBOSE=1)")
    .action(
      async (question: string, options: QueryCliOptions) => {
        try {
          assertQuerySaveOptions(options);
          const pageLimit = cliPageLimit(options.pages);
          applyProviderOption(options);
          setVerbose(verboseEnabled(options.verbose));
          applyLanguageOption(options.lang);
          requireProvider();
          await queryCommand(process.cwd(), question, { ...options, pageLimit });
        } catch (err) {
          console.error(`\x1b[31mError:\x1b[0m ${err instanceof Error ? err.message : err}`);
          process.exit(1);
        }
      },
    );
}
