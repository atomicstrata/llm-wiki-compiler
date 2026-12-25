/**
 * @file test/fixtures/conflict-review.ts
 * @description Drives the real ingest, `compile --review` and approve path with a
 * scripted provider, to reproduce a cross-source disagreement: an inaccurate
 * write-up and an accurate lab notebook describe the same experiment.
 *
 * The provider is the only stub. It answers extraction from the source text it is
 * handed, reports the disagreement through `contradicted_by` on the chosen
 * concept, and returns page bodies whose citations point at the lines the saved
 * sources actually have (ingest adds frontmatter, so lines are found, not assumed).
 */
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, vi } from "bun:test";
import { captureShowOutput } from "./review-show-helpers.js";
import { compileAndReport } from "../../src/compiler/index.js";
import { listCandidates } from "../../src/compiler/candidates.js";
import { ingestTextSource } from "../../src/commands/ingest.js";
import reviewApproveCommand from "../../src/commands/review-approve.js";
import { mockReconciliationProvider, useReconciliationProject } from "./reconciliation-project.js";
import type { CompileProjectCtx } from "./compile-project.js";

export const WRONG_CLAIM = "The trial ran for twelve weeks.";
export const RIGHT_CLAIM = "The notebook records the trial ending after four weeks.";
export const REVIEW_TITLE = "Trial 7 Review";
export const NOTEBOOK_TITLE = "Trial 7 Notebook";
export const REVIEW_SLUG = "trial-7-review";
export const NOTEBOOK_SLUG = "trial-7-notebook";

/** One concept the scripted extraction produces from one source. */
export interface ScriptedConcept { concept: string; claimText: string; contradictedBy?: string[]; reason?: string }
type SourceKey = "review" | "notebook";
const TEXT: Record<SourceKey, [string, string]> = {
  review: [REVIEW_TITLE, `# Review\n\n${WRONG_CLAIM}\nThe review was written from memory after the fact.\n`],
  notebook: [NOTEBOOK_TITLE, `# Notebook\n\n${RIGHT_CLAIM}\nEntries are dated on the day they were made.\n`],
};

/** Everything a test needs to stage and inspect one project. */
export interface ConflictProject {
  ctx: CompileProjectCtx;
  files: Record<SourceKey, string>;
  scripts: Partial<Record<SourceKey, ScriptedConcept>>;
  ingest(key: SourceKey): Promise<void>;
  compile(): Promise<void>;
  approveAll(): Promise<void>;
  page(slug: string): Promise<string>;
  pendingId(slug: string): Promise<string>;
  /** Output of `review show <id>` run from the project root, without earlier output. */
  show(id: string): Promise<string>;
}

/** 1-based line of the first line of `file` containing `needle`. */
async function lineOf(file: string, needle: string): Promise<number> {
  return (await readFile(file, "utf8")).split("\n").findIndex(line => line.includes(needle)) + 1;
}

/** Register the project lifecycle and a scripted provider; scripts are filled in by each test. */
export function useConflictProject(): ConflictProject {
  const ctx = useReconciliationProject({ dirSuffix: "conflict-review", sourceFile: "seed.md" });
  const project: ConflictProject = { ctx, files: { review: "", notebook: "" }, scripts: {}, ingest, compile, approveAll, page, pendingId, show };
  beforeEach(async () => {
    await rm(path.join(ctx.dir, "sources/seed.md"));
    project.scripts = {};
    const provider = mockReconciliationProvider();
    provider.toolCall.mockImplementation(async system => {
      const source = system.split("--- SOURCE DOCUMENT ---")[1];
      const key: SourceKey = source.includes("# Notebook") ? "notebook" : "review";
      const script = project.scripts[key]!;
      return JSON.stringify({ concepts: [{ concept: script.concept, summary: script.claimText, is_new: true, confidence: 0.8,
        contradicted_by: (script.contradictedBy ?? []).map(slug => ({ slug, reason: script.reason ?? "Describes the trial duration differently." })) }] });
    });
    provider.complete.mockImplementation(async (_system, messages) => {
      const concept = /"(.+?)"/u.exec(String(messages[0]?.content ?? ""))?.[1];
      const key = (Object.keys(project.scripts) as SourceKey[]).find(k => project.scripts[k]!.concept === concept)!;
      const file = project.files[key];
      const line = await lineOf(path.join(ctx.dir, "sources", file), project.scripts[key]!.claimText);
      return `${project.scripts[key]!.claimText} ^[${file}:${line}-${line}]`;
    });
  });
  async function ingest(key: SourceKey): Promise<void> {
    const [title, text] = TEXT[key];
    project.files[key] = (await ingestTextSource(ctx.dir, { title, text })).filename;
  }
  async function compile(): Promise<void> { await compileAndReport(ctx.dir, { review: true }); }
  async function approveAll(): Promise<void> {
    const previous = process.cwd();
    process.chdir(ctx.dir);
    try { for (const candidate of await listCandidates(ctx.dir)) await reviewApproveCommand(candidate.id); }
    finally { process.chdir(previous); }
  }
  async function show(id: string): Promise<string> {
    const previous = process.cwd();
    process.chdir(ctx.dir);
    try {
      vi.spyOn(console, "log").mockClear();
      return await captureShowOutput(id);
    } finally { process.chdir(previous); }
  }
  function page(slug: string): Promise<string> { return readFile(path.join(ctx.dir, "wiki/concepts", `${slug}.md`), "utf8"); }
  async function pendingId(slug: string): Promise<string> {
    return (await listCandidates(ctx.dir)).find(candidate => candidate.slug === slug)!.id;
  }
  return project;
}

/** Overwrite a saved source, as an author editing it after the page was compiled. */
export async function editSource(project: ConflictProject, key: SourceKey, text: string): Promise<void> {
  await writeFile(path.join(project.ctx.dir, "sources", project.files[key]), text);
}


/** Script for the live write-up that the notebook proposal will dispute. */
export const WRONG_SCRIPT: ScriptedConcept = { concept: REVIEW_TITLE, claimText: WRONG_CLAIM };
/** Script for the notebook concept that disputes it. */
export const RIGHT_SCRIPT: ScriptedConcept = { concept: NOTEBOOK_TITLE, claimText: RIGHT_CLAIM };

/** Publish the review write-up, then compile the notebook as a pending proposal naming it, with `extra` applied; returns its id. */
export async function stageNotebookAgainstLiveReview(project: ConflictProject, extra: Partial<ScriptedConcept> = {}): Promise<string> {
  project.scripts = { review: WRONG_SCRIPT, notebook: { ...RIGHT_SCRIPT, contradictedBy: [REVIEW_SLUG], ...extra } };
  await project.ingest("review");
  await project.compile();
  await project.approveAll();
  await project.ingest("notebook");
  await project.compile();
  return project.pendingId(NOTEBOOK_SLUG);
}
