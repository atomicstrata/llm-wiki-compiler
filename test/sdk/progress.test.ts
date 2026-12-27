/**
 * @file `onProgress`: a compile tells the host its step and counts, in order
 * and never backwards, on both entry points; and nothing the callback does
 * changes the compile.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, runCompilerOperation, SDK_FEATURES, type CompileProgress, type Wiki } from "../../src/index.js";
import { workDone } from "../../src/utils/compile-progress.js";
import { evidenceOf, hostModels, SOURCE_NAMES } from "./host-models.js";

let root: string;
let wiki: Wiki;

const compile = (onProgress?: (progress: CompileProgress) => void) => runCompilerOperation({ kind: "compile", root, models: hostModels([]), onProgress });

/** Compile and return every report. */
async function reportsOf(): Promise<CompileProgress[]> {
  const reports: CompileProgress[] = [];
  await compile((progress) => { reports.push(progress); });
  return reports;
}

/** The last report of each step, as `step finished/total`, in the order the steps began. */
function ends(reports: CompileProgress[]): string[] {
  const last = new Map(reports.map((report) => [report.step, `${report.step} ${report.finished}/${report.total}`]));
  return [...last.values()];
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-progress-"));
  wiki = await initWiki({ root });
  await writeFile(path.join(root, ".llmwiki/schema.json"), JSON.stringify({ version: 1, seedPages: [{ title: "Overview", kind: "overview", summary: "Everything." }] }));
  for (const title of SOURCE_NAMES.slice(0, 2)) await wiki.ingestText({ title, text: evidenceOf(title) });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("compile progress", () => {
  it("reports each step to its end, with the page count known before the first page", async () => {
    const reports = await reportsOf();
    // Four pages, each with one page vector and one chunk vector.
    expect(ends(reports)).toEqual(["reading-sources 2/2", "writing-pages 3/3", "writing-seed-pages 1/1", "updating-index 1/1", "embedding 8/8"]);
    expect(reports.find(({ step }) => step === "writing-pages")).toEqual({ step: "writing-pages", finished: 0, total: 3 });
  });

  it("raises the total when a new source brings in others, and never goes back", async () => {
    await compile();
    await wiki.ingestText({ title: "Gamma", text: evidenceOf("Gamma") });
    const reading = (await reportsOf()).filter(({ step }) => step === "reading-sources");
    expect(reading.map(({ finished, total }) => [finished, total])).toEqual([[0, 1], [1, 1], [1, 3], [2, 3], [3, 3]]);
  });

  it("leaves out steps with nothing to do", async () => {
    await compile();
    expect(ends(await reportsOf()).map((end) => end.split(" ")[0]!)).not.toContain("reading-sources");
  });

  it("tells a host that this version supports it", () => {
    expect(SDK_FEATURES.onProgress).toBe(true);
  });
});

describe("the callback cannot affect the compile", () => {
  it.each([
    ["throws", () => { throw new Error("host failure"); }],
    ["rejects", async () => { throw new Error("host failure"); }],
    ["never settles", () => new Promise<void>(() => {})],
  ])("when it %s", async (_label, onProgress) => {
    const result = await compile(onProgress);
    // Three pages from the sources, and the seed page.
    expect(result.pages.length).toBe(4);
    expect(result.errors).toEqual([]);
  });

  it("when it searches, which runs in the host's own context", async () => {
    const hostContext = new AsyncLocalStorage<string>();
    const seen = new Set<string | undefined>();
    const failures: string[] = [];
    const onProgress = () => {
      seen.add(hostContext.getStore());
      return wiki.search("subject").then(() => {}, (error: Error) => { failures.push(`${error.name} ${error.message}`); });
    };
    const result = await hostContext.run("host", () => compile(onProgress));
    expect(result.errors).toEqual([]);
    expect([...seen]).toEqual(["host"]);
    expect(failures.join()).not.toContain("operation_active");
  });

  it("when it does counted work of its own", async () => {
    const reports: CompileProgress[] = [];
    await compile((progress) => {
      reports.push(progress);
      if (progress.step === "embedding" && progress.finished === 0) workDone("embedding", 100);
    });
    expect(ends(reports)).toContain("embedding 8/8");
  });

  it("is refused before any effect when it is not a function", async () => {
    await expect(compile("log" as never)).rejects.toThrow("onProgress must be a function");
    await expect(wiki.compile({ onProgress: "log" as never })).rejects.toThrow("onProgress must be a function");
  });
});
