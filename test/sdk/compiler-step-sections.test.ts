/**
 * @file A compile in steps whose long sources are read in sections. Each
 * section waits for the one before it, a section is asked for a second time
 * after an answer that cannot be used, and only what the host has to replace
 * is named.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, runCompilerOperation, type CompilerChatCall } from "../../src/index.js";
import { runCompilerStep, type CompilerCallId, type CompilerStepResult } from "../../src/sdk/compiler-step.js";
import { chatAnswer, copyOf, filesOf, inOneGo, inSteps, MODELS, SETTINGS, sourceAbout, vectorAnswer } from "./step-fixture.js";

const EXTRACT = ["extract-concepts"];
const COMPILE = { compiledAt: "2026-01-31T09:30:00.000Z", sectionBytes: 2_000 } as const;
const EMPTY = JSON.stringify({ withdrawn_slugs: [], concepts: [] });
let folder: string, input: string;

/** A chapter of about 1,500 bytes about `subject`. */
const chapter = (subject: string): string => `## ${subject}\n\n${sourceAbout(subject)}\n${"Filler of the chapter.\n".repeat(60)}`;

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-step-sections-"));
  input = path.join(folder, "input");
  const wiki = await initWiki({ root: input });
  for (const [title, text] of [["Book", ["One", "Two", "Three"].map(chapter).join("\n")], ["Note", sourceAbout("Note", "Two")]]) await wiki.ingestText({ title: title!, text: text! });
});
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

type Asked = CompilerChatCall & CompilerCallId;
/** The text of the source or section a request reads. */
const documentOf = ({ system }: CompilerChatCall): string => system.split("--- SOURCE DOCUMENT ---").pop()!;
const reads = (call: CompilerChatCall, subject: string): boolean => call.purpose === "compile.extract-concepts" && documentOf(call).includes(`## ${subject}`);
/** The model's answer, which follows from the request without the names a step gives it. */
const modelAnswer = ({ id: _id, attempt: _attempt, ...call }: Asked): string => chatAnswer(call);
/** Whether a request reads a section of the long source. */
const isSection = (call: CompilerChatCall): boolean => call.purpose === "compile.extract-concepts" && /^## /m.test(documentOf(call));
/** The code and the answers to replace of a step that fails. */
const failureOf = (run: Promise<unknown>): Promise<unknown[]> => run.then(() => [], (error: { code: string; answers: unknown }) => [error.code, error.answers]);
/** One step on `root` whose host answers with `chat`. */
const step = (chat: (call: Asked) => string | undefined, root: string): Promise<CompilerStepResult> => runCompilerStep({
  ...COMPILE, root, modelSettings: SETTINGS, models: { ...MODELS, complete: async (call) => chat(call), embed: async (call) => vectorAnswer(call) },
});

describe("a compile in steps with long sources", () => {
  it("waits once for each section, and ends as in one go", async () => {
    const whole = await inOneGo(input, COMPILE);
    const { waits, ...steps } = await inSteps(input, COMPILE);
    expect(steps).toEqual(whole);
    expect(waits).toEqual([EXTRACT, EXTRACT, EXTRACT, ["generate-page"], ["embed-documents"]]);
  });

  it.each([
    { label: "is empty", bad: "" }, { label: "is no JSON", bad: "Sorry." }, { label: "is no text", bad: null as unknown as string },
    { label: "has a concept without a summary", bad: JSON.stringify({ withdrawn_slugs: [], concepts: [{ concept: "Two", summary: " ", is_new: true }] }) },
  ])("asks for a section again, under another id, when the first answer $label", async ({ bad }) => {
    const ids: string[] = [];
    const root = await copyOf(input), whole = await copyOf(input);
    const end = await step((call) => {
      if (!reads(call, "Two")) return modelAnswer(call);
      ids.push(call.id);
      expect(call.attempt).toBe(ids.length);
      return call.attempt === 1 ? bad : modelAnswer(call);
    }, root);
    expect(new Set(ids).size).toBe(2);
    let tries = 0;
    const complete = async (call: CompilerChatCall): Promise<string> => reads(call, "Two") && (tries += 1) === 1 ? bad ?? "" : chatAnswer(call);
    const result = await runCompilerOperation({ kind: "compile", ...COMPILE, root: whole, models: { ...MODELS, complete, embed: async (call) => vectorAnswer(call) } });
    expect(end).toMatchObject({ status: "done", result });
    expect(await filesOf(root)).toEqual(await filesOf(whole));
  });

  it("waits for the second answer when only the first is there", async () => {
    const open: string[] = [];
    const end = await step((call) => reads(call, "One") && call.attempt === 1 ? "" : reads(call, "One") ? void open.push(call.id) : modelAnswer(call), await copyOf(input));
    expect(end).toMatchObject({ status: "waiting", pending: open });
    expect(open).toHaveLength(1);
  });

  it("asks for the same requests after a host has changed what it got", async () => {
    // Sources are read side by side, so the ids come in no fixed order.
    const askedBy = async (chat: (call: Asked) => undefined): Promise<Set<string>> => {
      const end = await step(chat, await copyOf(input));
      return new Set(end.status === "waiting" ? end.pending : []);
    };
    const before = await askedBy(() => undefined);
    expect(before.size).toBe(2);
    await askedBy((call) => { call.tool!.input_schema.changed = true; });
    expect(await askedBy(() => undefined)).toEqual(before);
  });

  it.each([
    { bad: "Sorry.", reason: "invalid_concepts" },
    { bad: JSON.stringify({ withdrawn_slugs: [], concepts: [{ concept: "Two", summary: "It.", is_new: true, tags: [1, 2] }] }), reason: "invalid_concepts" },
    { bad: JSON.stringify({ withdrawn_slugs: [], concepts: [{ concept: "Two", summary: " ", is_new: true }] }), reason: "unusable_concepts" },
  ])("names both answers of a section when they are $bad, and asks for nothing that needs it", async ({ bad: answer, reason }) => {
    const bad: string[] = [], asked: string[] = [];
    const failure = step((call) => {
      asked.push(call.purpose === "compile.extract-concepts" ? documentOf(call).match(/## (\w+)/)?.[1] ?? "Note" : call.purpose);
      return reads(call, "Two") ? (bad.push(call.id), answer) : modelAnswer(call);
    }, await copyOf(input));
    expect(await failureOf(failure)).toEqual(["answer_unusable", bad.map((id) => ({ id, reason }))]);
    expect(asked.sort()).toEqual(["Note", "One", "Two", "Two"]);
  });

  it("names the answer of every section when none of them has a concept", async () => {
    const used: string[] = [];
    const failure = await failureOf(step((call) => isSection(call) ? (used.push(call.id), EMPTY) : modelAnswer(call), await copyOf(input)));
    expect(used).toHaveLength(3);
    expect(failure).toEqual(["answer_unusable", used.map((id) => ({ id, reason: "unusable_concepts" }))]);
  });

  it("names the answer of every section when together they leave an earlier page undecided", async () => {
    const complete = async (call: CompilerChatCall): Promise<string> => chatAnswer(call);
    await runCompilerOperation({ kind: "compile", ...COMPILE, root: input, models: { ...MODELS, complete, embed: async (call) => vectorAnswer(call) } });
    const book = path.join(input, "sources", (await readdir(path.join(input, "sources"))).find((name) => name.startsWith("book"))!);
    await writeFile(book, (await readFile(book, "utf8")).replaceAll("<Three>", "<Four>"));
    const used: string[] = [];
    const failure = await failureOf(step((call) => { if (isSection(call)) used.push(call.id); return modelAnswer(call); }, input));
    expect(used).toHaveLength(3);
    expect(failure).toEqual(["answer_unusable", used.map((id) => ({ id, reason: "unusable_concepts" }))]);
  });
});
