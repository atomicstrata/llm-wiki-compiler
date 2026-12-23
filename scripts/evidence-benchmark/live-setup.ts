/**
 * Input, path and setting validation for the live held-out run.
 *
 * Everything here runs before the first model call, so a bad manifest, a
 * clobbered output directory, a missing endpoint or a changed frozen file stops
 * the run while nothing has been spent. It states exactly what it verified in a
 * `checks` list that the run receipt carries, so the receipt never claims a
 * freeze it did not check: file hashes are compared only when a
 * `FREEZE-SHA256SUMS.txt` sits in the frozen directory, and source hashes only
 * for `corpus/sources/` entries that file lists.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { RequiredSpan } from "./live-context.js";
import type { BenchmarkInput } from "./types.js";
import { isInsideDir } from "../../src/utils/path-confine.js";
import { checkGoldSpans, validateBenchmark } from "./validate.js";

/** The parts of the frozen manifest the driver acts on. */
export interface Manifest {
  model: { answerAndCompile: string; answerParameters: { temperature: number; reasoning_effort: string; max_completion_tokens: number } };
  context: { tokenBudgetCappedArms: number; systemPrompt: string; userPrompt: string };
}

export interface LiveOptions {
  project: string; frozen: string; out: string; python: string | null;
  wholeDocument: boolean; contextLimitTokens: number | null; timeoutMs: number;
}

export interface Frozen {
  manifest: Manifest; manifestText: string; benchmarkRaw: unknown; benchmark: BenchmarkInput;
  extraSpans: Record<string, RequiredSpan[]>; sourceHashes: Map<string, string>; checks: string[];
}

const DEFAULT_TIMEOUT_MS = 300_000;
const FROZEN_FILES = ["manifest.json", "benchmark.json", "extra-required-spans.json"];

export const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

function flagValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}

function positiveInteger(raw: string | undefined, name: string): number | null {
  if (raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

/** Parse the CLI. Whole-document needs its model context limit stated, never assumed. */
export function parseLiveArgs(argv: string[], env: NodeJS.ProcessEnv): LiveOptions {
  const required = (name: string): string => {
    const value = flagValue(argv, name);
    if (value === undefined) throw new Error(`missing ${name}`);
    return path.resolve(value);
  };
  const wholeDocument = argv.includes("--whole-document");
  const contextLimitTokens = positiveInteger(flagValue(argv, "--context-limit-tokens"), "--context-limit-tokens");
  if (wholeDocument && contextLimitTokens === null) throw new Error("--whole-document requires --context-limit-tokens <the model's context window>");
  if (!wholeDocument && contextLimitTokens !== null) throw new Error("--context-limit-tokens only applies with --whole-document");
  if (!env.MEMRANK_PYTHON) throw new Error("Set MEMRANK_PYTHON to an interpreter with memrank==0.6.3");
  return {
    project: required("--project"), frozen: required("--frozen"), out: required("--out"), python: env.MEMRANK_PYTHON,
    wholeDocument, contextLimitTokens, timeoutMs: positiveInteger(flagValue(argv, "--timeout-ms"), "--timeout-ms") ?? DEFAULT_TIMEOUT_MS,
  };
}

/** The endpoint and credential are required up front; the credential is never echoed. */
export function requireEndpoint(env: NodeJS.ProcessEnv): void {
  if (!env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY must be set (any value for a local server)");
  let url: URL;
  try { url = new URL(env.OPENAI_BASE_URL ?? ""); } catch { throw new Error("OPENAI_BASE_URL must be an http(s) URL"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("OPENAI_BASE_URL must be an http(s) URL");
}

const isPositiveInteger = (value: unknown): boolean => Number.isInteger(value) && (value as number) > 0;
const isNonEmptyString = (value: unknown): boolean => typeof value === "string" && value !== "";

function hasValidParameters(p: Partial<Manifest["model"]["answerParameters"]> | undefined): boolean {
  return typeof p?.temperature === "number" && typeof p.reasoning_effort === "string" && isPositiveInteger(p.max_completion_tokens);
}

function hasValidContext(c: Partial<Manifest["context"]> | undefined): boolean {
  return isPositiveInteger(c?.tokenBudgetCappedArms) && typeof c?.systemPrompt === "string"
    && typeof c.userPrompt === "string" && c.userPrompt.includes("{context}") && c.userPrompt.includes("{question}");
}

function checkManifest(raw: unknown): Manifest {
  const m = raw as Partial<Manifest> | null;
  if (!isNonEmptyString(m?.model?.answerAndCompile) || !hasValidParameters(m?.model?.answerParameters) || !hasValidContext(m?.context)) {
    throw new Error("manifest.json is missing model, answerParameters, token budget or prompt fields the driver needs");
  }
  return m as Manifest;
}

const SUMS_LINE = /^[0-9a-f]{64} {2}\S/;
const SAFE_CASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A missing sums file means "not verified"; an unreadable or malformed one is an error, never a silent skip. */
async function readSums(frozen: string): Promise<Map<string, string> | null> {
  let text: string;
  try {
    text = await readFile(path.join(frozen, "FREEZE-SHA256SUMS.txt"), "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`FREEZE-SHA256SUMS.txt exists but is unreadable: ${(error as Error).message}`);
  }
  const lines = text.split("\n").filter(Boolean);
  const bad = lines.find((line) => !SUMS_LINE.test(line));
  if (bad !== undefined) throw new Error("FREEZE-SHA256SUMS.txt has a malformed line");
  const sums = new Map<string, string>();
  for (const line of lines) {
    const rel = path.posix.normalize(line.slice(66).trim());
    if (sums.has(rel)) throw new Error(`FREEZE-SHA256SUMS.txt lists ${rel} more than once`);
    sums.set(rel, line.slice(0, 64));
  }
  return sums;
}

const SOURCES_PREFIX = "corpus/sources/";

/** Frozen source hashes keyed like `loadCorpus` keys sources: the path under sources/, with native separators. */
function sourceHashesFrom(sums: Map<string, string> | null): Map<string, string> {
  const hashes = new Map<string, string>();
  for (const [rel, hash] of sums ?? []) {
    if (rel.startsWith(SOURCES_PREFIX)) hashes.set(rel.slice(SOURCES_PREFIX.length).split("/").join(path.sep), hash);
  }
  return hashes;
}

/**
 * The key a frozen file has in `FREEZE-SHA256SUMS.txt`: its path relative to the frozen directory's parent, spelled with
 * `/` like every line of that file (`readSums` normalizes with `path.posix`). `path.relative` answers with the host
 * separator, so on Windows the raw value (`frozen\\manifest.json`) would never match a recorded `frozen/manifest.json`.
 */
export function sumsKey(relative: string, separator: string = path.sep): string {
  return separator === "/" ? relative : relative.split(separator).join("/");
}

/** Read each frozen file once; the bytes hashed are the bytes parsed. */
async function readFrozenBytes(frozen: string, sums: Map<string, string> | null, checks: string[]): Promise<Map<string, Buffer>> {
  const base = path.dirname(frozen);
  const bytes = new Map<string, Buffer>();
  for (const name of FROZEN_FILES) {
    const data = await readFile(path.join(frozen, name));
    bytes.set(name, data);
    if (!sums) continue;
    const rel = sumsKey(path.relative(base, path.join(frozen, name)));
    const expected = sums.get(rel);
    if (!expected) throw new Error(`FREEZE-SHA256SUMS.txt does not list ${rel}`);
    if (sha256(data) !== expected) throw new Error(`${rel} differs from its frozen hash`);
  }
  checks.push(sums ? `verified sha256 of ${FROZEN_FILES.join(", ")} against FREEZE-SHA256SUMS.txt (same bytes parsed)` : "no FREEZE-SHA256SUMS.txt: frozen files NOT hash-verified");
  return bytes;
}

/** Case ids become file names in the output directory, so only a conservative, case-insensitively unique set is accepted. */
function checkCaseIds(benchmark: BenchmarkInput): void {
  const seen = new Set<string>();
  for (const { id } of benchmark.cases) {
    if (!SAFE_CASE_ID.test(id)) throw new Error(`case id ${JSON.stringify(id)} is not safe for artifact file names (use letters, digits, . _ -)`);
    if (seen.has(id.toLowerCase())) throw new Error(`case id ${id} collides with another id on a case-insensitive file system`);
    seen.add(id.toLowerCase());
  }
}

/** Load and validate the frozen inputs. Nothing is written. */
export async function loadFrozen(frozen: string): Promise<Frozen> {
  const checks: string[] = [];
  const sums = await readSums(frozen);
  const bytes = await readFrozenBytes(frozen, sums, checks);
  const manifestText = bytes.get("manifest.json")!.toString("utf-8");
  const benchmarkRaw: unknown = JSON.parse(bytes.get("benchmark.json")!.toString("utf-8"));
  const spans = JSON.parse(bytes.get("extra-required-spans.json")!.toString("utf-8")) as { requiredSpans?: Record<string, RequiredSpan[]> };
  if (!spans.requiredSpans || typeof spans.requiredSpans !== "object") throw new Error("extra-required-spans.json needs requiredSpans");
  const sourceHashes = sourceHashesFrom(sums);
  const benchmark = validateBenchmark(benchmarkRaw);
  checkCaseIds(benchmark);
  return { manifest: checkManifest(JSON.parse(manifestText)), manifestText, benchmarkRaw, benchmark, extraSpans: spans.requiredSpans, sourceHashes, checks };
}

function sourceLineText(sources: Map<string, string>, span: RequiredSpan): string | null {
  const content = sources.get(span.file);
  if (content === undefined) return null;
  const lines = content.replace(/\n$/, "").split("\n");
  return span.end > lines.length ? null : lines.slice(span.start - 1, span.end).join(" ");
}

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

function isWellFormedSpan(span: RequiredSpan | undefined): span is RequiredSpan {
  return typeof span?.file === "string" && typeof span.text === "string" && span.text.trim() !== ""
    && isPositiveInteger(span.start) && isPositiveInteger(span.end) && span.start <= span.end;
}

function checkSpan(caseId: string, span: RequiredSpan | undefined, sources: Map<string, string>): void {
  const lineText = isWellFormedSpan(span) ? sourceLineText(sources, span) : null;
  if (lineText === null || !collapse(lineText).includes(collapse(span!.text))) {
    throw new Error(`required span for ${caseId} is malformed or not found at ${span?.file}:${span?.start}-${span?.end}`);
  }
}

/** A required span must name a benchmark case, a present file, valid lines and text that those lines hold. */
function checkRequiredSpans(frozen: Frozen, sources: Map<string, string>): void {
  const ids = new Set(frozen.benchmark.cases.map((c) => c.id));
  for (const [caseId, spans] of Object.entries(frozen.extraSpans)) {
    if (!ids.has(caseId) || !Array.isArray(spans)) throw new Error(`required spans name unknown case ${caseId}`);
    for (const span of spans) checkSpan(caseId, span, sources);
  }
}

/** Everything that can be wrong with the inputs, checked before the output is claimed or any model is called. */
export function validateInputs(frozen: Frozen, sources: Map<string, string>): void {
  verifySources(sources, frozen.sourceHashes, frozen.checks);
  checkGoldSpans(frozen.benchmark, sources);
  checkRequiredSpans(frozen, sources);
  frozen.checks.push("validated gold spans, required spans and case ids before any model call");
}

/** Compare the project's sources with the frozen corpus hashes when the freeze lists them. */
function verifySources(sources: Map<string, string>, expected: Map<string, string>, checks: string[]): void {
  if (expected.size === 0) { checks.push("project sources NOT compared to a frozen corpus (none listed)"); return; }
  for (const [name, hash] of expected) {
    const text = sources.get(name);
    if (text === undefined || sha256(text) !== hash) throw new Error(`project source ${name} is missing or differs from the frozen corpus`);
  }
  if (sources.size !== expected.size) throw new Error("project sources hold files the frozen corpus does not list");
  checks.push(`verified ${expected.size} project sources against the frozen corpus hashes`);
}

/** Resolve an input that must already exist, so a symlink alias cannot hide where it really points. */
export async function resolveExisting(target: string, label: string): Promise<string> {
  try { return await realpath(target); } catch { throw new Error(`${label} ${target} does not exist`); }
}

/**
 * Claim the output directory atomically. The parent and the read-only inputs are
 * resolved first, so an alias into an input is refused, and a plain non-recursive
 * `mkdir` decides the race: exactly one caller creates the directory, every other
 * (or any existing destination) gets EEXIST and nothing inside it is touched.
 */
export async function claimOutput(out: string, inputs: string[]): Promise<string> {
  const parent = await resolveExisting(path.dirname(out), "--out parent directory");
  if (!(await stat(parent)).isDirectory()) throw new Error("--out parent must be a directory");
  const real = path.join(parent, path.basename(out));
  if (inputs.some((input) => isInsideDir(real, input) || isInsideDir(input, real))) throw new Error("--out must not be inside or contain the compiled project or frozen inputs");
  try {
    await mkdir(real);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`--out ${real} already exists; refusing to overwrite a prior run`);
    throw error;
  }
  return real;
}
