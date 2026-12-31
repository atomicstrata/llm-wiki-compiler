/**
 * @file A compile in steps recognises its input: every step on an equal copy
 * has the same run id, and a step on another project or with other options is
 * refused before it asks for anything.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki } from "../../src/index.js";
import { runCompilerStep, type CompilerStepRequest, type CompilerStepResult } from "../../src/sdk/compiler-step.js";
import { chatAnswer, copyOf, filesOf, MODELS, SETTINGS, sourceAbout, vectorAnswer } from "./step-fixture.js";

type Change = Partial<Omit<CompilerStepRequest, "root" | "models">> & { models?: object };
let folder: string, input: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-run-id-"));
  input = path.join(folder, "input");
  const wiki = await initWiki({ root: input });
  for (const subject of ["Alpha", "Beta"]) await wiki.ingestText({ title: subject, text: sourceAbout("Shared", subject) });
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

/** One step on `root` whose host has no answers, or all of them. */
const step = (root: string, { models, ...options }: Change = {}, answered = false): Promise<CompilerStepResult> => runCompilerStep({
  root, compiledAt: "2026-01-31T09:30:00.000Z", modelSettings: SETTINGS, ...options,
  models: { ...MODELS, complete: async (call) => answered ? chatAnswer(call) : undefined, embed: async (call) => answered ? vectorAnswer(call) : undefined, ...models },
});
const idOf = async (change: Change = {}): Promise<string> => (await step(await copyOf(input), change)).runId;

/** The id of a copy after `edit`. */
async function idAfter(edit: (root: string) => Promise<unknown>): Promise<string> {
  const root = await copyOf(input);
  await edit(root);
  return (await step(root)).runId;
}

describe("the run id", () => {
  it("is the same for every copy, and for what does not shape the result", async () => {
    const id = await idOf();
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    for (const change of [{ concurrency: 2 }, { signal: new AbortController().signal }, { onProgress: () => {} }, { content: {} }, { content: { sourcesSection: true, promptBudgetChars: 200_000, outputLanguage: null } }, { binaryEmbeddings: false }, { models: { extraction: { ...MODELS.extraction } } }]) {
      expect(await idOf(change)).toBe(id);
    }
    expect(await idOf({ rebuildSources: ["beta.md", "./alpha.md", "beta.md"] })).toBe(await idOf({ rebuildSources: ["alpha.md", "beta.md"] }));
  });

  it("changes with every option that shapes a request or the result", async () => {
    const changes: Change[] = [
      {}, { compiledAt: "2026-02-01T00:00:00.000Z" }, { modelSettings: "tokens=8192" }, { systemPolicy: "Be brief." }, { maxPromptBytes: 500_000 }, { sectionBytes: 5_000 }, { rebuildSources: ["alpha.md"] },
      { binaryEmbeddings: true }, { binaryEmbeddings: true, maxEmbeddingBytes: 9_000_000 }, { content: { outputLanguage: "German" } }, { content: { promptBudgetChars: 90_000 } }, { content: { sourcesSection: false } },
      { models: { chat: { provider: "host", model: "other" } } }, { models: { extraction: { provider: "host", model: "other" } } }, { models: { embeddingBatchSize: 5 } },
      { models: { embedding: { ...MODELS.embedding, dimensions: 3 } } }, { models: { embedding: { ...MODELS.embedding, fingerprint: "b".repeat(64) } } },
    ];
    const ids = await Promise.all(changes.map((change) => idOf(change)));
    expect(new Set(ids).size).toBe(changes.length);
  });

  it("changes with the project's files, but not with a lock, the log or a lint report", async () => {
    const id = await idOf();
    const write = (file: string) => async (root: string) => { await mkdir(path.dirname(path.join(root, file)), { recursive: true }); await appendFile(path.join(root, file), "{}\n"); };
    for (const file of ["sources/new.md", "sources/alpha.md", "sources/imports.tmp/new.md", "wiki/concepts/own.md"]) expect(await idAfter(write(file))).not.toBe(id);
    expect(await idAfter((root) => unlink(path.join(root, "sources", "beta.md")))).not.toBe(id);
    expect(await idAfter((root) => writeFile(path.join(root, ".llmwiki", "config.json"), JSON.stringify({ version: 1 })))).not.toBe(id);
    for (const file of ["log.md", ".llmwiki/last-lint.json", "originals/alpha.pdf", "sources/alpha.md.0123456789abcdef.tmp"]) expect(await idAfter(write(file))).toBe(id);
  });
});

describe("a step with a run id", () => {
  it("goes on with an equal copy", async () => {
    const runId = await idOf();
    expect(await step(await copyOf(input), { runId }, true)).toMatchObject({ status: "done", runId });
  });

  it("refuses the copy a step has already changed, and other options, before it asks for anything", async () => {
    const root = await copyOf(input);
    const { runId } = await step(root, {}, true);
    const complete = async (): Promise<never> => { throw new Error("asked"); };
    await expect(step(root, { runId, models: { complete } })).rejects.toMatchObject({ code: "step_mismatch" });
    const changed = await copyOf(input);
    await writeFile(path.join(changed, ".llmwiki", "config.json"), JSON.stringify({ version: 1, review: { hold: ["all"] } }));
    await expect(step(changed, { runId, models: { complete } })).rejects.toMatchObject({ code: "step_mismatch" });
    await expect(step(await copyOf(input), { runId, systemPolicy: "Be brief.", models: { complete } })).rejects.toMatchObject({ code: "step_mismatch" });
  });

  it("compiles the copy it was called for, also when the working directory changes meanwhile", async () => {
    const called = await copyOf(input), other = await copyOf(input);
    const before = await filesOf(other), home = process.cwd();
    try {
      process.chdir(path.dirname(called));
      const running = step("project", {}, true);
      process.chdir(path.dirname(other));
      expect(await running).toMatchObject({ status: "done" });
    } finally {
      process.chdir(home);
    }
    expect(await filesOf(other)).toEqual(before);
    expect(Object.keys(await filesOf(called))).toContain(path.join("wiki", "concepts", "shared.md"));
  });

  it("refuses a project with links in it", async () => {
    const root = await copyOf(input);
    await writeFile(path.join(folder, "outside.md"), "Text.");
    await symlink(path.join(folder, "outside.md"), path.join(root, "sources", "link.md"));
    await expect(step(root)).rejects.toMatchObject({ code: "unsupported_option" });
  });

  it("refuses a project with an unfinished write", async () => {
    const root = await copyOf(input);
    await mkdir(path.join(root, ".llmwiki", "journal"), { recursive: true });
    await writeFile(path.join(root, ".llmwiki", "journal", "broken.json"), "{");
    await expect(step(root)).rejects.toMatchObject({ code: "operation_invalid" });
  });
});
