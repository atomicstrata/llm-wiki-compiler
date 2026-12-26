/**
 * @file `onProgress` where the counts could go missing or mix: a direct
 * `wiki.compile`, which uses the configured provider instead of host models,
 * and two compiles of different projects at the same time.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createWiki, initWiki, runCompilerOperation, type CompileProgress } from "../../src/index.js";
import { mockSharedConceptProvider, useReconciliationProject } from "../fixtures/reconciliation-project.js";
import { evidenceOf, hostModels, SOURCE_NAMES } from "./host-models.js";

/** The last report of each step, as `step finished/total`, in the order the steps began. */
const ends = (reports: CompileProgress[]): string[] =>
  [...new Map(reports.map(({ step, finished, total }) => [step, `${step} ${finished}/${total}`])).values()];

describe("a direct wiki.compile", () => {
  const ctx = useReconciliationProject({ dirSuffix: "progress-facade", sourceContent: evidenceOf("Alpha") });

  it("reports its steps to their end", async () => {
    mockSharedConceptProvider(SOURCE_NAMES);
    const reports: CompileProgress[] = [];
    const result = await createWiki({ root: ctx.dir }).compile({ embeddings: false, onProgress: (progress) => { reports.push(progress); } });
    expect(result.errors).toEqual([]);
    expect(ends(reports)).toEqual(["reading-sources 1/1", "writing-pages 2/2", "updating-index 1/1"]);
  });
});

describe("two compiles at the same time", () => {
  const roots: string[] = [];
  afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

  /** A project with the first `count` test sources, not compiled yet. */
  async function projectOf(count: number): Promise<string> {
    const root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-progress-pair-"));
    roots.push(root);
    const wiki = await initWiki({ root });
    for (const title of SOURCE_NAMES.slice(0, count)) await wiki.ingestText({ title, text: evidenceOf(title) });
    return root;
  }

  /** Compile a new project of `count` sources and return every report. Its first model call waits for `ready`. */
  async function reportsOf(count: number, ready: () => Promise<void>): Promise<CompileProgress[]> {
    const root = await projectOf(count);
    const reports: CompileProgress[] = [];
    const models = hostModels([]);
    let waiting: Promise<void> | undefined;
    const complete: typeof models.complete = async (request) => {
      await (waiting ??= ready());
      return models.complete(request);
    };
    await runCompilerOperation({ kind: "compile", root, models: { ...models, complete }, onProgress: (progress) => { reports.push(progress); } });
    return reports;
  }

  it("each report exactly what they report alone", async () => {
    const alone = [await reportsOf(1, async () => {}), await reportsOf(3, async () => {})];
    // Neither gets an answer from its model before the other has asked too, so the two always overlap.
    let asked = 0;
    let bothAsked = () => {};
    const overlap = new Promise<void>((resolve) => { bothAsked = resolve; });
    const ready = (): Promise<void> => { if (++asked === 2) bothAsked(); return overlap; };
    expect(await Promise.all([reportsOf(1, ready), reportsOf(3, ready)])).toEqual(alone);
    expect(alone.map(ends)).toEqual([
      ["reading-sources 1/1", "writing-pages 2/2", "updating-index 1/1", "embedding 4/4"],
      ["reading-sources 3/3", "writing-pages 4/4", "updating-index 1/1", "embedding 8/8"],
    ]);
  });
});
