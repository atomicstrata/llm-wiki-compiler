/**
 * @file src/commands/proof.ts
 * @description `llmwiki proof` — a credential-free first-run proof.
 *
 * It writes a small authored sample (one source and its compiled wiki) into a
 * fresh directory, asks the production context-pack entry point (the one
 * `llmwiki context` and the MCP `get_context_pack` tool share) a question the
 * sample answers, and checks that the returned evidence carries the known fact
 * and the source line range that supports it. Retrieval is lexical: the
 * sample has no embeddings store, so no provider is called and no credentials
 * are needed.
 *
 * The directory is a new directory under the system temp root (honouring
 * TMPDIR) or the user's `--dir`. An occupied `--dir` is refused before
 * anything is written, so the proof can never overwrite a real project.
 * The command stops at the CLI side: the printed `serve --root` command is
 * what proves a chosen MCP client, which stays a separate step.
 */

import { mkdir, mkdtemp, readdir, stat, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { buildContextPack } from "../context/build.js";
import type { ContextPack } from "../context/types.js";
import { generateIndex } from "../compiler/indexgen.js";
import { withQuiet } from "../utils/output.js";
import {
  SAMPLE_FACT,
  SAMPLE_FACT_LINE,
  SAMPLE_FACT_LINES,
  SAMPLE_PROMPT,
  SAMPLE_SOURCE_FILE,
  sampleFiles,
} from "./proof-sample.js";

/** CLI-supplied options for `llmwiki proof`. */
export interface ProofCommandOptions {
  /** Empty (or absent) directory to build the sample in; default is a new temp directory. */
  dir?: string;
  /** Emit one JSON object instead of human output. */
  json?: boolean;
}

/** What the proof found in the returned evidence. */
export interface ProofEvidence {
  /** Source file, relative to `sources/`. */
  file: string;
  start: number;
  end: number;
  /** The cited source text the pack returned. */
  text: string;
}

/** Builds the pack the proof inspects; injectable so a failed retrieval can be tested. */
export type ProofPackBuilder = (root: string) => Promise<ContextPack>;

/** The production entry point, asked for source windows so the cited text comes back. */
const productionPackBuilder: ProofPackBuilder = (root) =>
  buildContextPack({ root, prompt: SAMPLE_PROMPT, includeSources: true, omitRoot: true });

/**
 * Find the sample fact with its line range in the pack's evidence, or null.
 * Both the citation and the materialized source window must match, so a pack
 * that names the range but lost the text (or the reverse) fails the proof.
 */
export function findProofEvidence(pack: ContextPack): ProofEvidence | null {
  for (const primary of pack.primary) {
    const cited = primary.citations.some(
      (c) => c.file === SAMPLE_SOURCE_FILE && c.start === SAMPLE_FACT_LINES.start && c.end === SAMPLE_FACT_LINES.end,
    );
    const window = primary.sourceWindows.find(
      (w) => w.file === SAMPLE_SOURCE_FILE && w.start === SAMPLE_FACT_LINES.start && w.end === SAMPLE_FACT_LINES.end,
    );
    if (cited && window && window.text === SAMPLE_FACT_LINE) {
      return { file: window.file, start: window.start, end: window.end, text: window.text };
    }
  }
  return null;
}

/** Create the proof directory: the user's empty `--dir`, or a new temp directory. */
async function prepareDirectory(dir: string | undefined): Promise<string> {
  if (dir === undefined) return mkdtemp(path.join(os.tmpdir(), "llmwiki-proof-"));
  const root = path.resolve(dir);
  const existing = await stat(root).catch(() => null);
  if (existing && !existing.isDirectory()) {
    throw new Error(`${root} exists and is not a directory. Pass an empty or new directory with --dir.`);
  }
  if (existing && (await readdir(root)).length > 0) {
    throw new Error(
      `${root} is not empty, so llmwiki proof left it untouched. Pass an empty or new directory with --dir, or omit --dir to use a temporary one.`,
    );
  }
  await mkdir(root, { recursive: true });
  return root;
}

/** Write every sample file without overwriting (`wx`), then build the wiki index. */
async function writeSample(root: string): Promise<void> {
  for (const [relative, content] of Object.entries(sampleFiles())) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, { encoding: "utf-8", flag: "wx" });
  }
  await withQuiet(() => generateIndex(root));
}

/** Commands that reuse the sample wiki, as printed and as returned in JSON. */
function reuseCommands(root: string): { context: string; serve: string } {
  return {
    context: `llmwiki context ${shellQuote(SAMPLE_PROMPT)} --include-sources`,
    serve: `llmwiki serve --root ${shellQuote(root)}`,
  };
}

/**
 * POSIX single-quote a word so a shell passes it through unchanged, whatever
 * `$`, backticks, spaces or apostrophes it holds. A double-quoted
 * `JSON.stringify` is not a substitute: `sh` still expands `$` inside it.
 */
function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/** "line 4" or "lines 4-5". */
function describeLines(start: number, end: number): string {
  return start === end ? `line ${start}` : `lines ${start}-${end}`;
}

/** Human rendering of a passed proof. */
function renderPass(root: string, evidence: ProofEvidence): string {
  const commands = reuseCommands(root);
  return [
    "llmwiki proof: PASS (no provider credentials used, no model calls)",
    "",
    `Sample wiki:  ${root}`,
    `Query:        ${SAMPLE_PROMPT}`,
    `Fact found:   "${SAMPLE_FACT}"`,
    `Citation:     ${path.join(root, "sources", evidence.file)} ${describeLines(evidence.start, evidence.end)}`,
    "",
    "Reuse this wiki:",
    `  cd ${shellQuote(root)} && ${commands.context}`,
    `  ${commands.serve}    # stdio MCP server; call the get_context_pack tool with includeSources: true`,
    "",
    "This proves the CLI and the context-pack path. To prove a specific MCP client, connect it to the serve command above and run the same query.",
  ].join("\n");
}

/** Print the outcome; JSON mode emits one object whether it passed or failed. */
function report(root: string, evidence: ProofEvidence | null, json: boolean): void {
  if (json) {
    const body = { version: 1, ok: evidence !== null, root, prompt: SAMPLE_PROMPT, evidence, commands: reuseCommands(root) };
    process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
  } else if (evidence) {
    process.stdout.write(`${renderPass(root, evidence)}\n`);
  } else {
    process.stderr.write(`llmwiki proof: FAIL — the context pack did not return "${SAMPLE_FACT}" with ${SAMPLE_SOURCE_FILE} ${describeLines(SAMPLE_FACT_LINES.start, SAMPLE_FACT_LINES.end)}. Sample left at ${root} for inspection.\n`);
  }
}

/**
 * Run the proof. Returns 0 when the fact and its citation come back and 1
 * when they do not; an occupied `--dir` throws before anything is written.
 */
export default async function proofCommand(
  options: ProofCommandOptions = {},
  buildPack: ProofPackBuilder = productionPackBuilder,
): Promise<number> {
  const root = await prepareDirectory(options.dir);
  await writeSample(root);
  const evidence = findProofEvidence(await withQuiet(() => buildPack(root)));
  report(root, evidence, options.json === true);
  return evidence ? 0 : 1;
}
