/**
 * @file `maxPromptBytes` through the SDK: every request of a compile stays
 * within it, the result says what was left out, a source that cannot be read
 * whole refuses the compile before anything is paid for, and the same project
 * sends the same requests again.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, PromptLimitError, runCompilerOperation, SDK_FEATURES, type CompilerChatCall, type Wiki } from "../../src/index.js";
import { evidenceOf, fileExists, hostModels, SOURCE_NAMES } from "./host-models.js";

const LIMIT = 9_000;
const TIME = "2026-01-31T09:30:00.000Z";
let folder: string;

/** A new project with `texts` as sources, each recorded at a fixed time. */
async function projectWith(name: string, texts: Record<string, string>): Promise<{ root: string; wiki: Wiki }> {
  const root = path.join(folder, name);
  const wiki = await initWiki({ root });
  await addSources(wiki, texts);
  return { root, wiki };
}

async function addSources(wiki: Wiki, texts: Record<string, string>): Promise<void> {
  for (const [title, text] of Object.entries(texts)) await wiki.ingestText({ title, text, ingestedAt: TIME });
}

/** The three test sources, each `lineCount` lines long, so that their shared page needs all of them. */
const sourcesOf = (lineCount: number): Record<string, string> =>
  Object.fromEntries(SOURCE_NAMES.map((name) => [name, `${evidenceOf(name)}\n${"漢字 more text\n".repeat(lineCount)}`]));

/** Compile and return the result with every chat request that was sent. */
async function compile(root: string, options: { maxPromptBytes?: number; concurrency?: number; rebuildSources?: string[]; content?: { promptBudgetChars: number } } = {}) {
  const requests: CompilerChatCall[] = [];
  const models = hostModels([]);
  const run = runCompilerOperation({
    kind: "compile", root, compiledAt: TIME, ...options,
    models: { ...models, complete: (request) => { requests.push(request); return models.complete(request); } },
  });
  return { requests, outcome: await run.then((result) => ({ result, error: undefined }), (error: unknown) => ({ result: undefined, error })) };
}

/** Requests in an order that does not depend on which was sent first. */
const inOrder = (requests: readonly CompilerChatCall[]): string[] => requests.map((request) => JSON.stringify(request)).sort();

/** What a request holds, in UTF-8 bytes, counted here independently of the compiler. */
const sizeOf = ({ system, messages, tool }: CompilerChatCall): number =>
  Buffer.byteLength([system, ...messages.map(({ content }) => content), tool ? JSON.stringify(tool) : ""].join(""));

beforeEach(async () => { folder = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-prompt-limit-")); });
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

describe("a compile with a prompt limit", () => {
  it("keeps every request within it and reports the source text a shared page lost", async () => {
    const { root } = await projectWith("a", sourcesOf(200));
    const free = await compile(root);
    expect(Math.max(...free.requests.map(sizeOf))).toBeGreaterThan(LIMIT);
    const limited = await compile((await projectWith("b", sourcesOf(200))).root, { maxPromptBytes: LIMIT });
    expect(limited.requests.length).toBe(free.requests.length);
    expect(Math.max(...limited.requests.map(sizeOf))).toBeLessThanOrEqual(LIMIT);
    const cut = limited.outcome.result!.leftOut!.filter(({ part }) => part === "source-text");
    expect(cut.map(({ prompt, name, from }) => `${prompt} ${name} ${from}`)).toEqual(SOURCE_NAMES.map((name) => `page shared ${name.toLowerCase()}.md`));
    // Every source still has a part in the shared page.
    const shared = limited.requests.find(({ messages }) => messages[0]!.content.includes('"Shared"'))!;
    for (const name of SOURCE_NAMES) expect(shared.system).toContain(`${name} evidence`);
  });

  it("sends the same requests again whatever finishes first", async () => {
    const sent = async (name: string, concurrency: number) => {
      const { requests, outcome } = await compile((await projectWith(name, sourcesOf(200))).root, { maxPromptBytes: LIMIT, concurrency });
      return { requests: inOrder(requests), leftOut: outcome.result!.leftOut };
    };
    expect(await sent("a", 1)).toEqual(await sent("b", 5));
  });

  it("keeps text after each source's frontmatter although the character budget is smaller than it", async () => {
    const source = (name: string): string => `---\nnote: ${"x".repeat(400)}\n---\n\n${evidenceOf(name)}\n${"More text.\n".repeat(200)}`;
    const { root } = await projectWith("a", {});
    for (const name of SOURCE_NAMES) await writeFile(path.join(root, "sources", `${name.toLowerCase()}.md`), source(name));
    const { requests, outcome } = await compile(root, { maxPromptBytes: 100_000, content: { promptBudgetChars: 100 } });
    const shared = requests.find(({ messages }) => messages[0]!.content.includes('"Shared"'))!;
    for (const name of SOURCE_NAMES) expect(shared.system).toContain(`${name} evidence`);
    expect(outcome.result!.leftOut!.filter(({ name, part }) => name === "shared" && part === "source-text")).toHaveLength(3);
  });

  it("changes no request when everything fits, and reports only when the option is set", async () => {
    const limited = await compile((await projectWith("a", sourcesOf(1))).root, { maxPromptBytes: 50_000 });
    const free = await compile((await projectWith("b", sourcesOf(1))).root);
    expect(limited.outcome.result!.leftOut).toEqual([]);
    expect(free.outcome.result).not.toHaveProperty("leftOut");
    expect(inOrder(limited.requests)).toEqual(inOrder(free.requests));
  });
});

describe("a page written from part of its sources", () => {
  it("is written again from all of them when a compile with more room names those sources", async () => {
    const { root, wiki } = await projectWith("a", {});
    const saved = await Promise.all(Object.entries(sourcesOf(200)).map(([title, text]) => wiki.ingestText({ title, text, ingestedAt: TIME })));
    const { leftOut } = (await compile(root, { maxPromptBytes: LIMIT })).outcome.result!;
    const cut = leftOut!.filter(({ part }) => part === "source-text").map(({ from }) => from!);
    expect(cut).toEqual(saved.map(({ filename }) => filename));
    expect((await compile(root)).requests).toEqual([]);
    const removed = await compile(root, { rebuildSources: [...cut, "removed.md"] });
    expect(removed.outcome.error).toBeInstanceOf(Error);
    expect(removed.requests).toEqual([]);
    const { requests, outcome } = await compile(root, { rebuildSources: cut });
    expect(outcome.error).toBeUndefined();
    const shared = requests.find(({ messages }) => messages[0]!.content.includes('"Shared"'))!;
    expect(shared.system.match(/漢字 more text/g)!.length).toBe(600);
  });
});

describe("a source that cannot be read whole", () => {
  it("refuses the compile before the first request, naming every such source as data", async () => {
    const { root } = await projectWith("a", { ...sourcesOf(1000), Alpha: evidenceOf("Alpha") });
    const { requests, outcome } = await compile(root, { maxPromptBytes: LIMIT });
    expect(requests).toEqual([]);
    expect(outcome.error).toBeInstanceOf(PromptLimitError);
    expect(outcome.error).toMatchObject({ code: "prompt_limit_exceeded", limit: LIMIT });
    const { prompts } = outcome.error as PromptLimitError;
    expect(prompts.map(({ prompt, name }) => `${prompt} ${name}`)).toEqual(["source beta.md", "source gamma.md"]);
    expect(prompts.every(({ bytes }) => bytes > LIMIT)).toBe(true);
    expect(await fileExists(root, "wiki/concepts/alpha.md")).toBe(false);
  });

  it("compiles once the limit is raised", async () => {
    const { root } = await projectWith("a", sourcesOf(1000));
    const { error } = (await compile(root, { maxPromptBytes: LIMIT })).outcome;
    const needed = Math.max(...(error as PromptLimitError).prompts.map(({ bytes }) => bytes));
    expect((await compile(root, { maxPromptBytes: needed })).outcome.result!.pages.length).toBe(4);
  });

  /** A compiled project whose long source shares a page with a short one that was just added. */
  async function longSourceBroughtIn(): Promise<string> {
    const { root, wiki } = await projectWith("a", { Alpha: sourcesOf(1000).Alpha! });
    await compile(root);
    await addSources(wiki, { Beta: evidenceOf("Beta") });
    return root;
  }

  it("is no obstacle when another source brings it in and its saved extraction is used", async () => {
    const { requests, outcome } = await compile(await longSourceBroughtIn(), { maxPromptBytes: LIMIT });
    expect(requests.filter(({ purpose }) => purpose === "compile.extract-concepts").length).toBe(1);
    expect(outcome.result!.leftOut).toContainEqual(expect.objectContaining({ prompt: "page", name: "shared", part: "source-text", from: "alpha.md" }));
  });

  it("is refused before its own request when another source brings it in and it must be read again", async () => {
    const root = await longSourceBroughtIn();
    const statePath = path.join(root, ".llmwiki/state.json");
    const state = JSON.parse(await readFile(statePath, "utf-8")) as { sources: Record<string, { extraction?: unknown }> };
    delete state.sources["alpha.md"]!.extraction;
    await writeFile(statePath, JSON.stringify(state));
    const { requests, outcome } = await compile(root, { maxPromptBytes: LIMIT });
    expect(requests.map(({ purpose }) => purpose)).toEqual(["compile.extract-concepts"]);
    expect((outcome.error as PromptLimitError).prompts.map(({ name }) => name)).toEqual(["alpha.md"]);
  });
});

describe("a page that cannot fit", () => {
  /** Many sources with long names, whose shared pages need more than a request that reads any of them. */
  const manySources = () => Object.fromEntries(Array.from({ length: 60 }, (_, note) => [`${"long-name-".repeat(8)}${note}`, `${evidenceOf("Alpha")} ${note}`]));

  it("is refused before any page is paid for or proposed, and nothing is skipped once the limit is raised", async () => {
    const { root } = await projectWith("a", manySources());
    const refused = await compile(root, { maxPromptBytes: LIMIT });
    expect((refused.outcome.error as PromptLimitError).prompts.map(({ prompt, name }) => `${prompt} ${name}`)).toEqual(["page shared", "page alpha"]);
    expect((refused.outcome.error as PromptLimitError).prompts.map(({ sources }) => sources)).toEqual([60, 60]);
    expect(new Set(refused.requests.map(({ purpose }) => purpose))).toEqual(new Set(["compile.extract-concepts"]));
    const raised = await compile(root, { maxPromptBytes: 100_000 });
    expect(raised.requests.length).toBe(62);
  });
});

describe("the option", () => {
  it.each([0, -1, 1.5, Number.NaN, "9000"])("is refused before any effect when it is %p", async (maxPromptBytes) => {
    const { root, wiki } = await projectWith("a", sourcesOf(1));
    await expect(wiki.compile({ maxPromptBytes: maxPromptBytes as number })).rejects.toThrow("maxPromptBytes must be a positive whole number");
    expect((await compile(root, { maxPromptBytes: maxPromptBytes as number })).requests).toEqual([]);
  });

  it("is refused by a dry run, which sends nothing", async () => {
    const { wiki } = await projectWith("a", sourcesOf(1));
    await expect(wiki.compileDryRun({ maxPromptBytes: LIMIT } as object)).rejects.toThrow("applies only to a real compile");
  });

  it("is named for hosts that must know it is supported", () => {
    expect(SDK_FEATURES.maxPromptBytes).toBe(true);
  });
});
