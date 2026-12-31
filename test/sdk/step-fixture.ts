/**
 * @file A compile in steps next to an uninterrupted one. The model's answers
 * follow from the request alone, so both ways can be compared file by file,
 * by their results and by the requests they send.
 */
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runCompilerOperation, type CompilerChatCall, type CompilerEmbeddingCall, type CompilerOperationModels } from "../../src/index.js";
import { runCompilerStep, type CompilerCallId, type CompilerStepRequest } from "../../src/sdk/compiler-step.js";
import { compilerRequestId, type CompilerRequest } from "../../src/sdk/compiler-request-id.js";
import type { CompileResult } from "../../src/utils/types.js";

export const SETTINGS = "tokens=4096";
const TIME = "2026-01-31T09:30:00.000Z";
/** More steps than any case here needs; a compile that keeps asking stops there. */
const MOST_STEPS = 60;

export const MODELS = {
  chat: { provider: "host", model: "writer" },
  extraction: { provider: "host", model: "reader" },
  embedding: { provider: "host", model: "vectors", dimensions: 2, fingerprint: "a".repeat(64) },
  embeddingBatchSize: 4,
} as const;

/** The text of a source about `subjects`. */
export const sourceAbout = (...subjects: string[]): string =>
  subjects.map((subject) => `This text has evidence for <${subject}>. `.repeat(3)).join("\n");

/** The subjects a prompt's text names. */
const subjectsIn = (text: string): string[] => [...new Set([...text.matchAll(/evidence for <([^>]+)>/g)].map(([, subject]) => subject!))].sort();
const digestOf = (value: unknown): Buffer => createHash("sha256").update(JSON.stringify(value)).digest();

/** The model's answer to a chat request. */
export function chatAnswer(call: CompilerChatCall): string {
  if (call.purpose === "compile.extract-concepts") {
    const source = JSON.stringify([call.system, call.messages]).split("--- SOURCE DOCUMENT ---").pop()!;
    const concepts = subjectsIn(source).map((concept) => ({ concept, summary: `What the text says about ${concept}.`, is_new: true }));
    return JSON.stringify({ withdrawn_slugs: [], concepts });
  }
  return `A page (${digestOf(call).toString("hex").slice(0, 8)}) on ${subjectsIn(call.system).join(", ") || "the wiki"}.\n\n${"More of it follows here. ".repeat(20)}`;
}

/** One vector for each input. */
export const vectorAnswer = ({ inputs }: CompilerEmbeddingCall): number[][] => inputs.map((input) => [...digestOf(input).subarray(0, 2)].map((byte) => byte / 255 + 0.1));

export type Options = Partial<Omit<CompilerStepRequest, "root" | "models">>;

/** A project as it ended: its files without the time of the log's entry, the result, and the ids that were asked for. */
export interface Outcome {
  readonly files: Record<string, string>;
  readonly result: CompileResult;
  readonly ids: readonly string[];
}

/** Every file of the project at `root`, by its path. */
export async function filesOf(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)).sort();
  const texts = await Promise.all(files.map(async (file) => (await readFile(file)).toString("latin1")));
  return Object.fromEntries(files.map((file, i) => [path.relative(root, file), file.endsWith("log.md") ? texts[i]!.replace(/^## \[[^\]]*\]/gm, "## [time]") : texts[i]!]));
}

/** A fresh copy of the project at `input`, beside it. */
export async function copyOf(input: string): Promise<string> {
  const root = path.join(await mkdtemp(path.join(path.dirname(input), "copy-")), "project");
  await cp(input, root, { recursive: true });
  return root;
}

/** Drop the saved readings of the sources, as in a project an older version compiled. */
export async function forgetExtractions(root: string): Promise<void> {
  const file = path.join(root, ".llmwiki", "state.json");
  const state = JSON.parse(await readFile(file, "utf8"));
  for (const source of Object.values<{ extraction?: unknown }>(state.sources)) delete source.extraction;
  await writeFile(file, JSON.stringify(state));
}

/** Compile a copy of `input` in one go. */
export async function inOneGo(input: string, options: Options = {}): Promise<Outcome> {
  const root = await copyOf(input);
  const ids = new Set<string>();
  const note = (request: CompilerRequest): void => { ids.add(compilerRequestId(request, options.modelSettings ?? SETTINGS)); };
  const models: CompilerOperationModels = {
    ...MODELS,
    complete: async (call) => {
      note({ kind: "chat", call, model: call.purpose === "compile.extract-concepts" ? MODELS.extraction : MODELS.chat, attempt: 1 });
      return chatAnswer(call);
    },
    embed: async (call) => { note({ kind: "embedding", call, model: MODELS.embedding }); return vectorAnswer(call); },
  };
  const { modelSettings: _label, ...rest } = options;
  const result = await runCompilerOperation({ kind: "compile", root, compiledAt: TIME, ...rest, models });
  return { files: await filesOf(root), result, ids: [...ids].sort() };
}

/** A request the host has recorded, with the answer the model would give. */
export interface Recorded { readonly id: string; readonly purpose: string; readonly answer: unknown }

/** What a host does with the requests that are still open: the ones whose answers arrive before the next step. */
export type Arrival = (open: readonly Recorded[]) => readonly Recorded[];

/** Compile in steps, each on a fresh copy of `input`, until it is done. */
export async function inSteps(input: string, options: Options = {}, arrival: Arrival = (open) => open): Promise<Outcome & { waits: string[][] }> {
  const saved = new Map<string, unknown>();
  const waits: string[][] = [];
  const ids = new Set<string>();
  let runId: string | undefined;
  for (let step = 0; step < MOST_STEPS; step++) {
    const root = await copyOf(input);
    const open = new Map<string, Recorded>();
    const lookUp = <T>({ id, attempt, purpose }: CompilerCallId & { purpose: string }, answer: () => T): T | undefined => {
      if (attempt !== 1) throw new Error("no request here is a second attempt");
      ids.add(id);
      if (saved.has(id)) return saved.get(id) as T;
      open.set(id, { id, purpose, answer: answer() });
      return undefined;
    };
    const models = {
      ...MODELS,
      complete: async ({ id, attempt, ...call }: CompilerChatCall & CompilerCallId) => lookUp({ id, attempt, purpose: call.purpose }, () => chatAnswer(call)),
      embed: async ({ id, attempt, ...call }: CompilerEmbeddingCall & CompilerCallId) => lookUp({ id, attempt, purpose: call.purpose }, () => vectorAnswer(call)),
    };
    const end = await runCompilerStep({ root, compiledAt: TIME, modelSettings: SETTINGS, runId, ...options, models });
    runId = end.runId;
    if (end.status === "done") return { files: await filesOf(root), result: end.result, ids: [...ids].sort(), waits };
    if ([...end.pending].sort().join() !== [...open.keys()].sort().join()) throw new Error("the step names other requests than it asked for");
    waits.push([...new Set([...open.values()].map(({ purpose }) => purpose.replace("compile.", "")))].sort());
    for (const { id, answer } of arrival([...open.values()])) saved.set(id, answer);
  }
  throw new Error(`still waiting after ${MOST_STEPS} steps`);
}
