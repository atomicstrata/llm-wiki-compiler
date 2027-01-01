/**
 * @file What a step does with a saved answer it cannot use: it names every such
 * answer it finds, asks for nothing that would build on them, and goes on as
 * usual once they are replaced.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, type CompilerChatCall } from "../../src/index.js";
import { checkCompilerAnswer, type CompilerAnswerProblem } from "../../src/sdk/compiler-answer.js";
import { runCompilerStep, type CompilerCallId, type CompilerStepModels, type CompilerStepResult } from "../../src/sdk/compiler-step.js";
import { chatAnswer, copyOf, forgetExtractions, MODELS, SETTINGS, sourceAbout, vectorAnswer } from "./step-fixture.js";

const concepts = (...list: unknown[]): string => JSON.stringify({ withdrawn_slugs: [], concepts: list });
const GOOD = { concept: "Alpha", summary: "All.", is_new: true };
let folder: string, input: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-answer-"));
  input = path.join(folder, "input");
  const wiki = await initWiki({ root: input });
  for (const subject of ["Alpha", "Beta", "Gamma"]) await wiki.ingestText({ title: subject, text: sourceAbout("Shared", subject) });
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

type Chat = (call: CompilerChatCall & CompilerCallId) => string | undefined;
/** Run one step on a copy of the input whose host gives `chat` answers. */
const step = async (chat: Chat, embed: CompilerStepModels["embed"] = async (call) => vectorAnswer(call), root?: string): Promise<CompilerStepResult> => runCompilerStep({
  root: root ?? await copyOf(input), compiledAt: "2026-01-31T09:30:00.000Z", modelSettings: SETTINGS, models: { ...MODELS, complete: async (call) => chat(call), embed },
});

describe("an answer that cannot be used", () => {
  it.each<{ label: string; purpose: string; answer: string; reason: CompilerAnswerProblem; next: string }>([
    { label: "a source's answer that is no JSON", purpose: "compile.extract-concepts", answer: "Sorry.", reason: "invalid_concepts", next: "compile.generate-page" },
    { label: "a source without concepts", purpose: "compile.extract-concepts", answer: concepts(), reason: "unusable_concepts", next: "compile.generate-page" },
    { label: "an empty page", purpose: "compile.generate-page", answer: " \n", reason: "empty_text", next: "compile.generate-seed-page" },
    { label: "a page of nothing but a reference to a line that does not exist", purpose: "compile.generate-page", answer: "^[9999]", reason: "empty_text", next: "compile.generate-seed-page" },
    { label: "an empty seed page", purpose: "compile.generate-seed-page", answer: "", reason: "empty_text", next: "compile.embed-documents" },
  ])("is named with all others beside it, and nothing after it is asked for: $label", async ({ purpose, answer, reason, next }) => {
    const seedPages = ["Overview", "Second", "Third"].map((title) => ({ title, kind: "overview", summary: "All." }));
    await writeFile(path.join(input, ".llmwiki", "schema.json"), JSON.stringify({ version: 1, defaultKind: "concept", kinds: {}, seedPages }));
    const asked: string[] = [], bad: string[] = [];
    const chat: Chat = (call) => {
      asked.push(call.purpose);
      if (call.purpose !== purpose) return chatAnswer(call);
      if (asked.filter((name) => name === purpose).length === 1) return undefined;
      bad.push(call.id);
      return answer;
    };
    const failure = step(chat, async (call) => { asked.push(call.purpose); return vectorAnswer(call); });
    await expect(failure).rejects.toMatchObject({ code: "answer_unusable" });
    expect(bad.length).toBeGreaterThan(1);
    expect(await failure.catch((error: { answers: unknown }) => error.answers)).toEqual(bad.map((id) => ({ id, reason })));
    expect(asked).not.toContain(next);
  });

  it("is one that leaves an earlier subject of the source undecided", async () => {
    const root = await copyOf(input);
    await step((call) => chatAnswer(call), undefined, root);
    await forgetExtractions(root);
    await writeFile(path.join(root, "sources", "alpha.md"), sourceAbout("Alpha", "Shared") + "\nMore.");
    const chat: Chat = (call) => JSON.stringify(call.messages).includes("More.") || call.system.includes("More.") ? concepts(GOOD) : chatAnswer(call);
    const answers = await step(chat, undefined, root).then(() => [], (error: { answers: unknown }) => error.answers);
    expect(answers).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{64}$/), reason: "unusable_concepts" }]);
  });

  it("is a batch of vectors in the wrong width, named beside a missing one", async () => {
    let batches = 0;
    const embed: CompilerStepModels["embed"] = async ({ inputs }) => (batches += 1) === 1 ? undefined : inputs.map(() => [1, 2, 3]);
    await expect(step((call) => chatAnswer(call), embed)).rejects.toMatchObject({ code: "answer_unusable", answers: [{ reason: "invalid_vectors" }] });
  });

  it("can be replaced under the same id", async () => {
    const bad = new Map<string, string>();
    const chat: Chat = (call) => {
      if (call.purpose === "compile.generate-page" && !bad.has(call.id)) { bad.set(call.id, ""); return ""; }
      return chatAnswer(call);
    };
    await expect(step(chat)).rejects.toMatchObject({ code: "answer_unusable" });
    expect(await step(chat)).toMatchObject({ status: "done" });
  });
});

describe("checkCompilerAnswer", () => {
  const extraction = { kind: "chat", model: MODELS.extraction, attempt: 1, call: { purpose: "compile.extract-concepts", system: "s", messages: [] } } as const;
  const page = { ...extraction, call: { ...extraction.call, purpose: "compile.generate-page" } } as const;
  const vectors = { kind: "embedding", model: MODELS.embedding, call: { purpose: "compile.embed-documents", inputs: ["a", "b"] } } as const;

  it("accepts what a compile can use", () => {
    for (const answer of [concepts(GOOD), concepts({ ...GOOD, tags: ["one"] }), concepts(), JSON.stringify({ concepts: JSON.stringify([GOOD]) })]) expect(checkCompilerAnswer(extraction, answer)).toBeUndefined();
    expect(checkCompilerAnswer(page, "Text.")).toBeUndefined();
    expect(checkCompilerAnswer(vectors, [[1, 2], [3, 4]])).toBeUndefined();
  });

  it("says what is wrong with anything else", () => {
    for (const answer of ["{", "[]", "{}", concepts(GOOD, { concept: "Beta" }), concepts({ ...GOOD, concept: "!?" }), concepts({ ...GOOD, tags: [1, 2] })]) expect(checkCompilerAnswer(extraction, answer)).toBe("invalid_concepts");
    for (const answer of ["", "\n ", undefined, null, { text: "Text." }]) expect(checkCompilerAnswer(page, answer)).toBe("empty_text");
    for (const answer of [undefined, "ab", [[1, 2]], [[1, 2], [3]], [[1, 2], [3, 4], [5, 6]], [[1, 2], [3, Number.NaN]], [[1, 2], [3, "4"]], [[1, 2], [3, 1e39]]]) expect(checkCompilerAnswer(vectors, answer)).toBe("invalid_vectors");
  });
});
