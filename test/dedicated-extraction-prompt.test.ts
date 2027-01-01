/**
 * @file test/dedicated-extraction-prompt.test.ts
 * @description What a dedicated extraction endpoint is told. It is sent a
 * schema and no function tool, so its prompt must name the fields of the answer
 * instead of asking for a tool. Driven through the real compiler, OpenAI SDK
 * and HTTP; the answers are fixture data, so nothing here shows that a model
 * does better.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../src/compiler/index.js";
import { extractionFingerprint, extractionSourceHash } from "../src/compiler/extraction-snapshot.js";
import { dedicatedAnswerLine } from "../src/compiler/extraction-output.js";
import { fitSourceRequest, requiredSourceBytes } from "../src/compiler/prompt-fit.js";
import { activeConceptExtractionTool, buildExtractionPrompt, PROMPT_VERSION } from "../src/compiler/prompts.js";
import { activeReExtractionTool } from "../src/compiler/re-extraction.js";
import { extractionProviderIdentity } from "../src/utils/extraction-provider.js";
import { splitModelProject, type SplitModelProject } from "./fixtures/split-model-project.js";
import type { RecordedRequest } from "./fixtures/split-model-server.js";
import { restoreEnv, stubEnv } from "./stubs.js";

const SOURCE = "# Sample\n\nRetries must not import twice.";
const TOOL_LINE = "Use the extract_concepts tool to return your findings.";
const EXTRACTION_SETTINGS = ["LLMWIKI_EXTRACTION_MODEL", "LLMWIKI_EXTRACTION_BASE_URL", "LLMWIKI_EXTRACTION_API_KEY"];

let project: SplitModelProject;

beforeEach(async () => {
  project = await splitModelProject({ dirSuffix: "dedicated-prompt", sourceFile: "alpha.md", sourceContent: SOURCE });
  spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await project.close();
  restoreEnv();
});

/** Extract on the writing provider, with function tools. */
function withoutDedicatedRoute(): void {
  for (const name of EXTRACTION_SETTINGS) stubEnv(name, undefined);
}

/** The names of the fields that the schema on the wire asks for. */
function fieldsOf(request: RecordedRequest): string[] {
  type Properties = Record<string, { items?: { properties?: Properties } }>;
  const { properties } = request.body.response_format!.json_schema.schema as { properties: Properties };
  return [...Object.keys(properties), ...Object.keys(properties.concepts.items!.properties!)];
}

/** The prompt without the source, whose text must not count as an instruction. */
function instructions(system: string): string {
  return system.slice(0, system.indexOf("--- SOURCE DOCUMENT ---"));
}

describe("the prompt of a dedicated extraction endpoint", () => {
  it("names every field of the schema it is sent, and no tool", async () => {
    expect((await compileAndReport(project.root)).errors).toEqual([]);
    const [request] = project.extract.requests;
    const [system, user] = request.body.messages!;
    expect(fieldsOf(request).filter((name) => !instructions(system.content).includes(name))).toEqual([]);
    expect(fieldsOf(request)).toContain("tags");
    expect(system.content).not.toContain("extract_concepts tool");
    expect(system.content).toEndWith(SOURCE);
    expect(user).toEqual({ role: "user", content: "Extract the key concepts from this source." });
  });

  it("asks for withdrawn slugs only when earlier concepts are reassessed", async () => {
    await compileAndReport(project.root);
    await writeFile(path.join(project.root, "sources/alpha.md"), `${SOURCE} A retry carries the same key.`);
    const { behavior } = project.extract;
    behavior.extractionContent = JSON.stringify({ ...JSON.parse(behavior.extractionContent), withdrawn_slugs: [] });
    expect((await compileAndReport(project.root)).errors).toEqual([]);
    const [first, again] = project.extract.requests;
    expect(fieldsOf(again)).toContain("withdrawn_slugs");
    expect(again.body.messages![0].content).toContain("a top-level `withdrawn_slugs` array");
    expect(first.body.messages![0].content).not.toContain("withdrawn_slugs");
  });

  it.each([["a whole source", undefined], ["a section", { number: 2, count: 3, found: [] }]])("says how to answer when %p withdraws nothing", (_, part) => {
    const { system, tools } = fitSourceRequest("alpha.md", SOURCE, "", ["idempotency"], part);
    expect(system).toContain("a top-level `withdrawn_slugs` array of strings. Return `[]` if there are none.");
    expect(tools![0]!.input_schema.required).toContain("withdrawn_slugs");
  });

  it("ties saved extractions to the withdrawal instruction too", () => {
    const line = dedicatedAnswerLine(activeReExtractionTool());
    expect(line).toContain("withdrawn_slugs");
    expect(extractionFingerprint()).toBe(extractionSourceHash(JSON.stringify([
      PROMPT_VERSION, ...extractionProviderIdentity(), buildExtractionPrompt("", "", [], undefined, line), activeConceptExtractionTool(),
    ])));
  });

  it("leaves the prompt alone where extraction has its function tool", async () => {
    withoutDedicatedRoute();
    await compileAndReport(project.root).catch(() => undefined);
    const system = project.writer.requests[0].body.messages![0].content;
    expect(system).toContain(`\n${TOOL_LINE}\n`);
    expect(system).not.toContain("Return a JSON object");
  });

  it("counts the named fields towards maxPromptBytes", async () => {
    const limit = requiredSourceBytes(SOURCE, "", []) - 1;
    await expect(compileAndReport(project.root, { maxPromptBytes: limit })).rejects.toMatchObject({ code: "prompt_limit_exceeded", limit });
    expect(project.extract.requests).toHaveLength(0);
    withoutDedicatedRoute();
    expect(requiredSourceBytes(SOURCE, "", [])).toBeLessThan(limit);
  });

  it("marks the pages it leads to, so an export can tell them from pages made with the function tool", async () => {
    await compileAndReport(project.root);
    const page = await readFile(path.join(project.root, "wiki/concepts/idempotency.md"), "utf8");
    expect(page).toMatch(new RegExp(`^promptVersion: ${PROMPT_VERSION}-dedicated$`, "m"));
  });

  it("does not reuse concepts extracted before the fields were named", () => {
    const before = extractionSourceHash(JSON.stringify([
      PROMPT_VERSION, ...extractionProviderIdentity(), buildExtractionPrompt("", ""), activeConceptExtractionTool(),
    ]));
    expect(extractionFingerprint()).not.toBe(before);
  });
});
