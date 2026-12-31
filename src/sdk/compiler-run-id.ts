/**
 * @file The id of a compile in steps: a hash of its input. Steps with the same
 * id ask for the same answers. A step on a changed copy, with other options or
 * under another version would ask for some of them again, so it is refused.
 *
 * Every file in the project's three folders counts and not only what a compile
 * reads, because a list of those could miss one without anybody noticing.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import pLimit from "p-limit";
import packageJson from "../../package.json" with { type: "json" };
import { normalizeRebuildSources } from "../compiler/rebuild-sources.js";
import { journalHealth } from "../trust/journal-health.js";
import { listConfinedDirBounded, type ConfinedDirEntry } from "../utils/confined-dir.js";
import { DEFAULT_PROMPT_BUDGET_CHARS, LAST_LINT_FILE, LLMWIKI_DIR, LOCK_FILE, SOURCES_DIR } from "../utils/constants.js";
import { MAX_BINARY_STORE_BYTES } from "../utils/embeddings-binary.js";
import { shouldRethrowEmbeddingFailure } from "../utils/embeddings-batch.js";
import { digestPlannedLeaf } from "../utils/planned-bytes.js";
import { CompilerOperationError } from "./compiler-model-scope.js";
import type { CompilerOperationContent, CompilerOperationModels, CompilerOperationRequest } from "./compiler-operation-types.js";
import { canonicalJson, COMPILER_STEP_CONTRACT } from "./compiler-request-id.js";

const HASHED_FOLDERS = [SOURCES_DIR, "wiki", LLMWIKI_DIR];
/** What a run leaves behind without changing the project: locks, the finished journal, and the report of the last lint. */
const NOT_INPUT: ReadonlySet<string> = new Set([LOCK_FILE, `${LOCK_FILE}.reclaim`, `${LLMWIKI_DIR}/journal`, LAST_LINT_FILE]);
/** A file that is still being written under its temporary name. */
const UNFINISHED = /\.(tmp|writing)$/;
const MAX_FOLDER_ENTRIES = 1_000_000;
const FILES_AT_ONCE = 16;

type CompileOptions = Omit<Extract<CompilerOperationRequest, { kind: "compile" }>, "kind" | "root" | "models">;

/** What shapes a compile besides the project's files. */
export interface CompilerRunSettings {
  readonly options: CompileOptions;
  readonly models: Omit<CompilerOperationModels, "complete" | "embed">;
  readonly modelSettings: string;
}

/** The entries of `folder`, none when it does not exist. */
async function entriesOf(root: string, folder: string): Promise<ConfinedDirEntry[]> {
  const listing = await listConfinedDirBounded(root, folder, MAX_FOLDER_ENTRIES);
  if (listing.kind === "unavailable") throw new CompilerOperationError("unsupported_option");
  return listing.kind === "absent" ? [] : listing.entries;
}

/** The files below `folder`, by their path in the project. */
async function filesBelow(root: string, folder: string): Promise<string[]> {
  const files: string[] = [];
  for (const { name, kind } of await entriesOf(root, folder)) {
    const file = `${folder}/${name}`;
    if (NOT_INPUT.has(file) || (kind === "file" && UNFINISHED.test(name))) continue;
    if (kind === "directory") files.push(...await filesBelow(root, file));
    else if (kind === "file") files.push(file);
    // A link's target is not part of the copy, so its content could change between two steps.
    else throw new CompilerOperationError("unsupported_option");
  }
  return files;
}

/** The project's files with the hash of their content, in a fixed order. */
async function projectFiles(root: string): Promise<[file: string, hash: string][]> {
  const files = (await Promise.all(HASHED_FOLDERS.map((folder) => filesBelow(root, folder)))).flat().sort();
  const limit = pLimit(FILES_AT_ONCE);
  return Promise.all(files.map((file) => limit(async (): Promise<[string, string]> =>
    [file, await digestPlannedLeaf(root, path.join(root, file), path.join(root, path.dirname(file)), MAX_BINARY_STORE_BYTES)])));
}

/** The host's prompt options with their defaults. */
const promptOptions = ({ outputLanguage = null, promptBudgetChars = DEFAULT_PROMPT_BUDGET_CHARS, sourcesSection = true }: CompilerOperationContent = {}): object =>
  ({ outputLanguage, promptBudgetChars, sourcesSection });

/** How the vectors are saved, with the limit that applies. */
const embeddingStorage = ({ binaryEmbeddings = false, maxEmbeddingBytes }: CompileOptions): object =>
  ({ binaryEmbeddings, maxEmbeddingBytes: binaryEmbeddings ? Math.min(maxEmbeddingBytes ?? MAX_BINARY_STORE_BYTES, MAX_BINARY_STORE_BYTES) : maxEmbeddingBytes });

/** The models by name, and what decides which texts go into one embedding request. */
function modelIdentities({ chat, extraction = chat, embedding, embeddingBatchSize }: CompilerRunSettings["models"]): object {
  return {
    chat: [chat.provider, chat.model], extraction: [extraction.provider, extraction.model],
    embedding: [embedding.provider, embedding.model, embedding.dimensions, embedding.fingerprint], embeddingBatchSize,
  };
}

/** The settings that shape a request or the result, with their defaults. How many calls run at once, a signal and the progress callback do not. */
function shapingSettings({ options, models, modelSettings }: CompilerRunSettings): object {
  const { compiledAt, systemPolicy, maxPromptBytes, sectionBytes, rebuildSources } = options;
  return {
    compiledAt, systemPolicy, maxPromptBytes, sectionBytes, modelSettings,
    // Anything but a list is refused by the compile.
    rebuildSources: Array.isArray(rebuildSources) ? normalizeRebuildSources(rebuildSources) : rebuildSources,
    content: promptOptions(options.content), storage: embeddingStorage(options), models: modelIdentities(models),
    strictEmbeddings: shouldRethrowEmbeddingFailure(),
  };
}

/** What a compile sorts names by; it differs between machine images. */
const sortingRules = (): string[] => [new Intl.Collator().resolvedOptions().locale, process.versions.icu ?? ""];

/**
 * The id of the compile that `settings` and the project at `root` stand for.
 * Refuses a project with an unfinished write, which the compile would repair
 * first, and one with links in it.
 */
export async function compilerRunId(root: string, settings: CompilerRunSettings): Promise<string> {
  if ((await journalHealth(root)).status !== "ok") throw new CompilerOperationError("operation_invalid");
  const input = { contract: COMPILER_STEP_CONTRACT, version: packageJson.version, sorting: sortingRules(), settings: shapingSettings(settings), files: await projectFiles(root) };
  return createHash("sha256").update(canonicalJson(input), "utf8").digest("hex");
}
