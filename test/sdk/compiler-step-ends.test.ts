/**
 * @file How a step ends when more than answers are missing: a real failure or
 * an abort is reported as that, a missing answer never as a failure, and the
 * project's lock is free after every end.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, loadProfile } from "../../src/index.js";
import { runCompilerStep, type CompilerStepModels, type CompilerStepRequest } from "../../src/sdk/compiler-step.js";
import type { LLMProvider } from "../../src/utils/provider.js";
import { writeCandidate } from "../../src/compiler/candidates.js";
import { AnswerPending } from "../../src/utils/answer-pending.js";
import { EMBEDDINGS_FILE, QUARANTINED_EMBEDDINGS_FILE } from "../../src/utils/constants.js";
import { collectEligibleLivePages, contentHashesOf } from "../../src/utils/embeddings-collect.js";
import { embedTextBatch } from "../../src/utils/embeddings-batch.js";
import { writePendingEmbeddings } from "../../src/utils/pending-embeddings.js";
import { fullEmbeddingMarker } from "../fixtures/embedding-marker-capacity.js";
import { fileExists } from "./host-models.js";
import { chatAnswer, forgetExtractions, MODELS, SETTINGS, sourceAbout, vectorAnswer } from "./step-fixture.js";

/** Longer than any page may be. */
const TOO_LONG = 12 * 1024 * 1024;
const STRICT = "LLMWIKI_EMBED_STRICT";
let root: string, strict: string | undefined;

beforeEach(async () => {
  strict = process.env[STRICT];
  root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-step-ends-"));
  const wiki = await initWiki({ root });
  for (const subject of ["Alpha", "Beta", "Gamma"]) await wiki.ingestText({ title: subject, text: sourceAbout("Shared", subject) });
});
afterEach(async () => {
  if (strict === undefined) delete process.env[STRICT]; else process.env[STRICT] = strict;
  await rm(root, { recursive: true, force: true });
});

/** Run one step whose host has every chat answer and vector, except for what `models` says. */
const step = (models: Partial<CompilerStepModels>, options: Partial<Omit<CompilerStepRequest, "root" | "models">> = {}) =>
  runCompilerStep({
    root, compiledAt: "2026-01-31T09:30:00.000Z", modelSettings: SETTINGS, ...options,
    models: { ...MODELS, complete: async (call) => chatAnswer(call), embed: async (call) => vectorAnswer(call), ...models },
  });
/** Give the project two seed pages. */
const addSeedPages = () => writeFile(path.join(root, ".llmwiki", "schema.json"), JSON.stringify({
  version: 1, defaultKind: "concept", kinds: {}, seedPages: ["Overview", "Second"].map((title) => ({ title, kind: "overview", summary: "All." })),
}));
const lockIsFree = async (): Promise<boolean> => !(await fileExists(root, ".llmwiki/lock"));

describe("a step", () => {
  it("reports a failed lookup, also when it comes after a missing answer", async () => {
    let asked = 0;
    const complete = async (): Promise<undefined> => { if ((asked += 1) > 1) throw new Error("the store is down"); };
    await expect(step({ complete })).rejects.toThrow("the store is down");
    expect(await lockIsFree()).toBe(true);
  });

  it("reports an abort instead of waiting", async () => {
    const stop = new AbortController();
    const complete = async (): Promise<undefined> => { stop.abort(); };
    await expect(step({ complete }, { signal: stop.signal })).rejects.toMatchObject({ code: "operation_aborted" });
    expect(await lockIsFree()).toBe(true);
  });

  it.each(["", "1"])("waits for vectors, whether embedding failures count or not (%p)", async (value) => {
    process.env[STRICT] = value;
    await writePendingEmbeddings(root, [{ pageId: "concepts/gone", attempts: 2 }]);
    const end = await step({ embed: async () => undefined });
    expect(end).toMatchObject({ status: "waiting" });
    // Four pages in one request, and their texts in one more.
    expect(end.status === "waiting" && end.pending).toHaveLength(2);
    expect(await lockIsFree()).toBe(true);
  });

  it.each(["", "1"])("reports pages that get no vectors instead of waiting for the others (%p)", async (value) => {
    process.env[STRICT] = value;
    await writePendingEmbeddings(root, fullEmbeddingMarker("count", 1).slice(1));
    await expect(step({ embed: async () => undefined })).rejects.toThrow(/deferred|compile_incomplete/);
  });

  it("reports a page left out in strict mode instead of waiting, although it keeps its vectors", async () => {
    process.env[STRICT] = "1";
    const complete: CompilerStepModels["complete"] = async (call) => call.purpose === "compile.extract-concepts" ? chatAnswer(call) : "The same text every time.";
    await step({ complete });
    await writePendingEmbeddings(root, fullEmbeddingMarker("count", 1).slice(1));
    await writeFile(path.join(root, "sources", "aaa.md"), sourceAbout("Aaa"));
    await expect(step({ complete, embed: async () => undefined }, { rebuildSources: ["alpha.md"] })).rejects.toThrow("deferred");
  });

  it("reports a page whose vectors were given up instead of waiting for the others", async () => {
    await step({});
    const pages = await collectEligibleLivePages(root, await loadProfile(root));
    const contentHash = contentHashesOf(pages).get("concepts/alpha")!;
    await rm(path.join(root, EMBEDDINGS_FILE));
    await writePendingEmbeddings(root, [{ pageId: "concepts/alpha", attempts: 9, contentHash }], QUARANTINED_EMBEDDINGS_FILE);
    await expect(step({ embed: async () => undefined })).rejects.toMatchObject({ code: "compile_incomplete" });
  });

  it.each([
    { label: "a source without concepts", purpose: "compile.extract-concepts", answer: JSON.stringify({ withdrawn_slugs: [], concepts: [] }), missing: "compile.generate-page" },
    { label: "a page that may not be written", purpose: "compile.generate-page", answer: "x".repeat(TOO_LONG), missing: "compile.generate-seed-page" },
    { label: "an empty page", purpose: "compile.generate-page", answer: "", missing: "compile.generate-seed-page" },
  ])("reports $label instead of waiting for later answers", async ({ purpose, answer, missing }) => {
    await addSeedPages();
    let bad = 0;
    const complete: CompilerStepModels["complete"] = async (call) => {
      if (call.purpose === missing) return undefined;
      return call.purpose === purpose && (bad += 1) === 1 ? answer : chatAnswer(call);
    };
    await expect(step({ complete })).rejects.toMatchObject({ code: "compile_incomplete" });
  });

  it.each([
    { label: "a source without concepts", purpose: "compile.extract-concepts", answer: JSON.stringify({ withdrawn_slugs: [], concepts: [] }) },
    { label: "an empty page", purpose: "compile.generate-page", answer: "" },
  ])("reports $label instead of waiting for the others beside it", async ({ purpose, answer }) => {
    let asked = 0;
    const complete: CompilerStepModels["complete"] = async (call) => call.purpose !== purpose ? chatAnswer(call) : (asked += 1) === 2 ? answer : undefined;
    await expect(step({ complete })).rejects.toMatchObject({ code: "compile_incomplete" });
    expect(asked).toBeGreaterThan(2);
  });

  it.each(["compile.generate-page", "compile.generate-seed-page"])("reports a page held for review instead of waiting for %s", async (missing) => {
    await addSeedPages();
    await writeCandidate(root, { title: "Alpha", slug: "alpha", summary: "A draft.", sources: ["alpha.md"], body: "---\ntitle: Alpha\n---\n\nText.\n", reviewMode: "imported", expectedTargetHash: "0".repeat(64) });
    const complete: CompilerStepModels["complete"] = async (call) => call.purpose === missing && !/<Alpha>/.test(call.system) ? undefined : chatAnswer(call);
    await expect(step({ complete })).rejects.toMatchObject({ code: "compile_incomplete" });
  });

  it("reports an empty seed page instead of waiting for the next one", async () => {
    await addSeedPages();
    let seeds = 0;
    const complete: CompilerStepModels["complete"] = async (call) => call.purpose !== "compile.generate-seed-page" ? chatAnswer(call) : (seeds += 1) === 1 ? "" : undefined;
    await expect(step({ complete })).rejects.toMatchObject({ code: "compile_incomplete" });
  });

  it("reports a source without concepts instead of waiting for unchanged sources", async () => {
    await step({});
    await forgetExtractions(root);
    await writeFile(path.join(root, "sources", "none.md"), "Nothing new.");
    await writeFile(path.join(root, "sources", "delta.md"), sourceAbout("Shared", "Delta"));
    const complete: CompilerStepModels["complete"] = async (call) => /Nothing new|<Delta>/.test(JSON.stringify([call.system, call.messages])) ? chatAnswer(call) : undefined;
    await expect(step({ complete })).rejects.toMatchObject({ code: "compile_incomplete" });
  });

  it("rebuilds the sources it was called with, also when the host changes its list", async () => {
    await step({});
    const rebuildSources = ["alpha.md"];
    const asked: string[] = [];
    const end = step({ complete: async (call) => { asked.push(JSON.stringify([call.system, call.messages])); return undefined; } }, { rebuildSources });
    rebuildSources[0] = "beta.md";
    expect(await end).toMatchObject({ status: "waiting" });
    expect(asked.map((text) => /<Alpha>/.test(text))).toEqual([true]);
  });

  it("names the models it started with, also when the host changes its objects", async () => {
    const asked = async (change: boolean): Promise<readonly string[]> => {
      const embedding = { ...MODELS.embedding };
      const end = await step({ embedding, embed: async () => undefined }, { onProgress: () => { if (change) embedding.fingerprint = "b".repeat(64); } });
      return end.status === "waiting" ? end.pending : [];
    };
    const first = await asked(false);
    expect(first.length).toBeGreaterThan(0);
    expect(await asked(true)).toEqual(first);
  });

  it("keeps every vector of a provider that fills the same list again", async () => {
    const list: number[][] = [];
    const provider = { embedBatch: async ([text]: string[]) => { list[0] = text === "A" ? [1, 2] : [3, 4]; return list; } } as unknown as LLMProvider;
    expect(await embedTextBatch(provider, ["A", "B"], 1, 2)).toEqual([[1, 2], [3, 4]]);
  });

  it("keeps the vectors of a host that fills the same list again", async () => {
    // One text, another one, and the first again, which is not asked for twice.
    const complete: CompilerStepModels["complete"] = async (call) => call.purpose === "compile.extract-concepts" ? chatAnswer(call) : /<Beta>/.test(call.system) ? "Another text." : "One text.";
    const vectorOf = (text: string) => vectorAnswer({ purpose: "compile.embed-documents", inputs: [text] })[0]!;
    const list: number[][] = [];
    const embed: CompilerStepModels["embed"] = async ({ inputs }) => { list[0] = vectorOf(inputs[0]!); return list; };
    await step({ embeddingBatchSize: 1, complete, embed });
    const { chunks } = JSON.parse(await readFile(path.join(root, EMBEDDINGS_FILE), "utf8")) as { chunks: { text: string; vector: number[] }[] };
    expect(chunks.map(({ text }) => text).sort()).toEqual(["Another text.", "Another text.", "One text.", "One text."]);
    expect(chunks.map(({ vector }) => vector)).toEqual(chunks.map(({ text }) => vectorOf(text)));
  });

  it("does not count a missing vector as a failed request", async () => {
    const seen: string[] = [];
    const note = (what: string) => (indices: number[]): void => { seen.push(`${what} ${indices.join()}`); };
    const provider = { embedBatch: async ([text]: string[]) => { if (text === "A") throw new AnswerPending(); return [[1, 2]]; } } as unknown as LLMProvider;
    const observer = { sending: note("sending"), succeeded: note("succeeded"), failed: note("failed") };
    await expect(embedTextBatch(provider, ["A", "B"], 1, 2, "document", observer)).rejects.toBeInstanceOf(AnswerPending);
    expect(seen).toEqual(["sending 0", "sending 1", "succeeded 1"]);
  });

  it("asks once for a request that two sources share", async () => {
    await writeFile(path.join(root, "sources", "twin.md"), sourceAbout("Twin"));
    await writeFile(path.join(root, "sources", "other.md"), sourceAbout("Twin"));
    const asked: string[] = [];
    const end = await step({ complete: async ({ id }) => { asked.push(id); return undefined; } });
    expect(asked).toHaveLength(4);
    expect(end).toEqual({ status: "waiting", pending: asked });
  });

  it("refuses what it cannot do before it asks for anything", async () => {
    const complete = async (): Promise<never> => { throw new Error("asked"); };
    await expect(step({ complete }, { sectionBytes: 5_000 })).rejects.toMatchObject({ code: "unsupported_option" });
    await expect(step({ complete }, { compiledAt: undefined })).rejects.toMatchObject({ code: "operation_invalid" });
    await writeFile(path.join(root, ".llmwiki", "config.json"), JSON.stringify({ version: 1, review: { hold: ["all"] } }));
    await expect(step({ complete })).rejects.toMatchObject({ code: "unsupported_option" });
  });
});
