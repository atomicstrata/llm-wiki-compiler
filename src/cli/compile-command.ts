/**
 * @file Registers `compile`: compile sources/ into the wiki.
 *
 * Besides the incumbent flags, `compile` carries the batch flags of a project
 * whose segmented compile state is the authority (`--batch-size`,
 * `--restart`), `--no-embeddings`, and the read-only report of a batch run
 * (`--report <runId> [--cursor <c>]`). The report is served BEFORE the
 * expected-scale and provider credential checks: it reads only the run store
 * and calls no model. Otherwise the expected-scale check and the compile
 * body's own option routing refuse before any credential is asked for.
 *
 * `--rebuild-source <ids...>` forces the named sources to be extracted again
 * (ADDITIVE: every other pending change is still compiled). The ids are
 * normalized and refused, after the expected-scale check and BEFORE the
 * provider credential check. `--dry-run` prints the next compile's plan and
 * never reaches the provider check at all: it calls no model and writes no
 * page, state, candidate or run store.
 *
 * `--max-concepts <n>` opts this compile into an explicit per-source concept
 * budget (`maxConceptsPerSource`): the extraction prompt and the tool schema's
 * `maxItems` state it, and an oversized extraction result fails before page
 * generation rather than being trimmed. Omitting it keeps the default request
 * with no prompt modifier, so an untouched project never recompiles because
 * this flag exists. The value is refused before the provider check.
 *
 * A batch compile refuses `--no-pages-limit`, `--review` and an embeddings
 * refresh before any effect (`src/compiler/batch/driver.ts`); on an ordinary
 * project every incumbent flag behaves as it always has.
 */

import type { Command } from "commander";
import compileCommand from "@atomicstrata/llmwiki-core/modules/commands/compile";
import { addProviderOption, applyProviderOption, type ProviderOption } from "@atomicstrata/llmwiki-core/modules/cli/provider-option";
import { parseConcurrencyFlag } from "@atomicstrata/llmwiki-core/modules/compiler/concurrency";
import { applyLanguageOption } from "@atomicstrata/llmwiki-core/modules/utils/output-language";
import { applySourcesSectionOption } from "@atomicstrata/llmwiki-core/modules/utils/sources-section";
import { setVerbose } from "@atomicstrata/llmwiki-core/modules/utils/output";
import { assertCompileOptionsRoutable, assertScaleReady, checkedRebuildSources, compileDryRunCommand, compileReportCommand, MAX_CONCEPT_BUDGET } from "@atomicstrata/llmwiki-core/compiler-cli";
import { verboseEnabled } from "./verbose.js";
import { readInstructions } from "./instructions.js";
import { requireCompileProvider } from "./require-provider.js";

interface CompileOptions extends ProviderOption {
  review?: boolean;
  lang?: string;
  sourcesSection?: boolean;
  pagesLimit?: boolean;
  instructions?: string;
  concurrency?: string;
  verbose?: boolean;
  batchSize?: string;
  restart?: boolean;
  embeddings?: boolean;
  report?: string;
  cursor?: string;
  rebuildSource?: string[];
  dryRun?: boolean;
  maxConcepts?: string;
  maxPromptBytes?: string;
  sectionBytes?: string;
}

/** The checks `compile` runs before work; injectable so a test can observe the credential guard. */
export interface CompileCommandDeps {
  /** The compile-aware provider credential guard (exits on failure); embedding credentials only when embeddings refresh. */
  requireCompileProvider(refreshEmbeddings?: boolean): void;
}

const DEFAULT_DEPS: CompileCommandDeps = { requireCompileProvider };

/** A strictly positive integer flag, or a refusal naming it. */
function parseBatchSize(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`--batch-size must be a positive integer (got ${value.slice(0, 40)})`);
  return Number(value);
}

/** The explicit concept budget of `--max-concepts`, or a refusal naming the flag and its range. */
function parseMaxConcepts(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > MAX_CONCEPT_BUDGET) {
    throw new Error(`--max-concepts must be an integer from 1 to ${MAX_CONCEPT_BUDGET} (got ${value.slice(0, 40)})`);
  }
  return Number(value);
}

/** The budget option for `--max-concepts`; nothing when omitted, so the default prompt and modifiers stay unchanged. */
function conceptBudgetOption(value: string | undefined): { maxConceptsPerSource?: number } {
  return value === undefined ? {} : { maxConceptsPerSource: parseMaxConcepts(value) };
}

/** The number of a flag that counts bytes, as the compile option it sets; nothing when omitted. */
function byteOption(flag: string, option: "maxPromptBytes" | "sectionBytes", value: string | undefined): { maxPromptBytes?: number; sectionBytes?: number } {
  if (value === undefined) return {};
  if (!/^\d+$/.test(value) || Number(value) < 1) throw new Error(`${flag} must be a positive whole number (got ${value.slice(0, 40)})`);
  return { [option]: Number(value) };
}

/** The compile options of the parsed flags (the batch ones only when given). */
function compileOptionsOf(options: CompileOptions, systemPolicy: string | undefined): Parameters<typeof compileCommand>[0] {
  return {
    review: options.review, concurrency: parseConcurrencyFlag(options.concurrency), systemPolicy,
    noPagesLimit: options.pagesLimit === false,
    ...(options.embeddings === false ? { embeddings: false } : {}),
    ...(options.batchSize === undefined ? {} : { batchSize: parseBatchSize(options.batchSize) }),
    ...(options.restart ? { restart: true } : {}),
    ...conceptBudgetOption(options.maxConcepts),
    ...byteOption("--max-prompt-bytes", "maxPromptBytes", options.maxPromptBytes),
    ...byteOption("--section-bytes", "sectionBytes", options.sectionBytes),
  };
}

/** `compileOptions` with the canonical rebuild selection, only when one was given. */
function withRebuildSources(compileOptions: Parameters<typeof compileCommand>[0], rebuildSources: string[] | undefined): Parameters<typeof compileCommand>[0] {
  return rebuildSources === undefined ? compileOptions : { ...compileOptions, rebuildSources };
}

/** Apply the flags that shape the run's environment, then the expected-scale check; returns the system policy. */
async function preparedEnvironment(options: CompileOptions): Promise<string | undefined> {
  applyProviderOption(options);
  setVerbose(verboseEnabled(options.verbose));
  applyLanguageOption(options.lang);
  applySourcesSectionOption(options.sourcesSection);
  const systemPolicy = await readInstructions(options.instructions);
  // A project blocked by its expected scale refuses before the provider check; the lock rechecks.
  await assertScaleReady(process.cwd());
  return systemPolicy;
}

/** Flag combinations that would otherwise be silently ignored, each with its refusal. */
const FLAG_CONFLICTS: ReadonlyArray<readonly [(options: CompileOptions) => boolean, string]> = [
  [(o) => o.report !== undefined && (o.rebuildSource !== undefined || o.dryRun === true), "--report reads a batch run's report; it takes no --rebuild-source or --dry-run"],
  [(o) => o.report !== undefined && o.maxConcepts !== undefined, "--report reads a batch run's report; it takes no --max-concepts"],
  [(o) => o.maxPromptBytes !== undefined && (o.report !== undefined || o.dryRun === true), "--max-prompt-bytes applies to a real compile; it takes no --report or --dry-run"],
  [(o) => o.sectionBytes !== undefined && o.report !== undefined, "--report reads a batch run's report; it takes no --section-bytes"],
  [(o) => o.sectionBytes !== undefined && o.maxConcepts !== undefined, "--section-bytes cannot be combined with --max-concepts"],
  [(o) => o.cursor !== undefined && o.report === undefined, "--cursor applies only with --report <runId>"],
  [(o) => o.dryRun === true && (o.restart === true || o.batchSize !== undefined), "--dry-run plans the next compile; --restart and --batch-size apply only to a real batch run"],
];

/** Refuse flag combinations that would otherwise be silently ignored. */
function assertFlagCombination(options: CompileOptions): void {
  for (const [conflicts, refusal] of FLAG_CONFLICTS) if (conflicts(options)) throw new Error(refusal);
}

/** Run one compile from the parsed flags (a report page and a dry run need no provider; a report checks nothing first). */
async function runCompile(options: CompileOptions, deps: CompileCommandDeps): Promise<void> {
  assertFlagCombination(options);
  if (options.report !== undefined) return compileReportCommand(options.report, options.cursor);
  const systemPolicy = await preparedEnvironment(options);
  // Refused before the provider check (and before any effect); the compile re-checks under its lock.
  const rebuildSources = await checkedRebuildSources(process.cwd(), options.rebuildSource);
  const compileOptions = withRebuildSources(compileOptionsOf(options, systemPolicy), rebuildSources);
  if (options.dryRun) return compileDryRunCommand(compileOptions);
  // An option this project's compile body does not support refuses here, before any credential is asked for.
  await assertCompileOptionsRoutable(process.cwd(), compileOptions ?? {});
  deps.requireCompileProvider(options.embeddings !== false);
  await compileCommand(compileOptions);
}

/** Add every `compile` option, incumbent flags first, in help order. */
function addCompileOptions(command: Command): Command {
  return addProviderOption(command)
    .option("--no-pages-limit", "Remove the requested 3–8 concepts per source; allow source-supported results with no pages")
    .option("--instructions <path>", "Add UTF-8 project instructions for this compile (max 64 KiB); changing or omitting them recompiles affected pages")
    .option(
      "--review",
      "Write generated pages as review candidates under .llmwiki/candidates/ instead of mutating wiki/. Orphan-marking for deleted sources is deferred until the next non-review compile.",
    )
    .option(
      "--lang <code>",
      "Target language for generated wiki content (e.g. \"Chinese\", \"ja\", \"zh-CN\"). Equivalent to setting LLMWIKI_OUTPUT_LANG.",
    )
    .option(
      "--no-sources-section",
      "Stop requesting a trailing ## Sources section; changing this preference recompiles affected pages. Equivalent to LLMWIKI_SOURCES_SECTION=off; unset it and omit this flag to restore the default.",
    )
    .option(
      "--concurrency <n>",
      "Max concurrent LLM calls during compile (or set LLMWIKI_COMPILE_CONCURRENCY; default 5)",
    )
    .option(
      "--max-concepts <n>",
      `Explicit per-source concept budget for extraction (1-${MAX_CONCEPT_BUDGET}; the default request when omitted). The prompt and tool schema state it; an extraction returning more fails before page generation instead of being trimmed. Changing it recompiles affected pages`,
    )
    .option(
      "--max-prompt-bytes <n>",
      "The most one model request may hold, in UTF-8 bytes. Context such as related pages is left out first and source text last; a source that cannot be read whole refuses the compile",
    )
    .option(
      "--section-bytes <n>",
      "Read a source longer than this many UTF-8 bytes in sections of at most that size, one model request each, instead of whole (at least 1000)",
    )
    .option("--no-embeddings", "Skip the semantic-search embeddings refresh for this compile")
    .option("--batch-size <n>", "Segmented projects only: sources (or pages) per resumable checkpoint (default 100)")
    .option("--restart", "Segmented projects only: supersede the active batch run and start over from the current inputs")
    .option(
      "--rebuild-source <ids...>",
      "Extract these sources again (source-relative ids, e.g. notes/a.md) even when unchanged; never reuses their old extraction. ADDITIVE, not a filter: every other new, changed or deleted source is still compiled",
    )
    .option(
      "--dry-run",
      "Print the next compile's plan as JSON (sources, affected owners, known pages, call estimates) with no model call, no provider check and no page/state/candidate/run-store write; a segmented project registers only the standard transient indexed-reader lease",
    )
    .option("--report <runId>", "Print one page of a batch run's per-source and per-page report as JSON (read-only; needs no provider)")
    .option("--cursor <cursor>", "With --report: continue after this cursor")
    .option("--verbose", "Print detailed progress (or set LLMWIKI_VERBOSE=1)");
}

/**
 * Add the options and action of the `compile` command.
 *
 * @param command - The declared `compile` command.
 * @param deps - The pre-work checks; the CLI uses the real credential guard.
 */
export function registerCompileCommand(command: Command, deps: CompileCommandDeps = DEFAULT_DEPS): void {
  addCompileOptions(command).action(async (options: CompileOptions) => {
    try {
      await runCompile(options, deps);
    } catch (err) {
      console.error(`\x1b[31mError:\x1b[0m ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    }
  });
}
