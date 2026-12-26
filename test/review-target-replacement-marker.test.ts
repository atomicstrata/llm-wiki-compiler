/**
 * Any writer that replaces a stale (or marked) compile proposal for a concept page keeps
 * the edit unresolved, so a later plain compile still never publishes over it. The store
 * does this where the replacement happens, so an import fallback and a lint fix are
 * covered without per-producer code.
 */
import { describe, it, expect, vi, beforeEach } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates } from "../src/compiler/candidates.js";
import { runOkfImport } from "../src/import/run.js";
import { lintFixProposeCommand } from "../src/commands/lint-fix-propose.js";
import { installResearchProfile } from "./fixtures/research-profile.js";
import { writeTypedBundle } from "./fixtures/okf-typed-bundle.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";
import { conceptPage, holdLowConfidence, stubProvider } from "./fixtures/review-target-approve.js";

const ctx = useCompileProject({ dirSuffix: "review-target-replacement", sourceContent: "# Sample\n\nInbox Thing is described here." });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const OLD = "---\ntitle: Inbox Thing\n---\nOriginal text.\n";
const EDITED = "---\ntitle: Inbox Thing\n---\nAn edit made after the proposal.\n";
const SLUG = "inbox-thing";
const page = () => conceptPage(ctx.dir, SLUG);
const DOC = "---\ntype: papers\nx-llmwiki:\n  entityType: nonexistent\n  lifecycle:\n    field: stage\n    state: imported\ntitle: Inbox Thing\nauthors:\n  - A. Author\n---\n\nImported body.\n";

async function holdThenEdit(): Promise<string> {
  await installResearchProfile(ctx.dir);
  await writeFile(page(), OLD);
  await holdLowConfidence(ctx.dir);
  stubProvider([{ concept: "Inbox Thing", confidence: 0.2 }]);
  const id = (await compileAndReport(ctx.dir, {})).candidates![0]!;
  await writeFile(page(), EDITED);
  vi.restoreAllMocks();
  return id;
}

async function importFallback(): Promise<void> {
  const bundle = await writeTypedBundle(ctx.dir, { "inbox/thing.md": DOC });
  const report = await runOkfImport(ctx.dir, bundle, {});
  expect(report.typed![0]!.outcome).toBe("mismatch-fallback");
}

/** After another source change, a plain compile leaves the page alone and the one proposal marked. */
async function plainCompileStaysHeld(live: string): Promise<void> {
  stubProvider([{ concept: "Inbox Thing", confidence: 0.9 }]);
  await writeFile(path.join(ctx.dir, "sources", "sample.md"), "# Sample\n\nInbox Thing changed again.");
  await compileAndReport(ctx.dir, {});
  expect(await readFile(page(), "utf8")).toBe(live);
  const pending = (await listCandidates(ctx.dir)).filter(c => c.slug === SLUG);
  expect(pending).toHaveLength(1);
  expect(pending[0]?.unresolvedEdit).toBe(true);
}

describe("a replacement keeps an unresolved edit unresolved", () => {
  it("a stale compile proposal replaced by a mismatch fallback import", async () => {
    await holdThenEdit();
    await importFallback();
    await plainCompileStaysHeld(EDITED);
  });

  it("a marked proposal replaced the same way", async () => {
    await holdThenEdit();
    stubProvider([{ concept: "Inbox Thing", confidence: 0.9 }]);
    await writeFile(path.join(ctx.dir, "sources", "sample.md"), "# Sample\n\nChanged once.");
    await compileAndReport(ctx.dir, {});
    vi.restoreAllMocks();
    expect((await listCandidates(ctx.dir)).find(c => c.slug === SLUG)?.unresolvedEdit).toBe(true);
    await importFallback();
    await plainCompileStaysHeld(EDITED);
  });

  it("a stale compile proposal replaced by a lint fix proposal", async () => {
    await holdThenEdit();
    await writeFile(path.join(ctx.dir, "wiki/concepts/sdpa.md"), '---\ntitle: "Scaled Dot-Product Attention"\n---\nBody.\n');
    const linked = `${EDITED}Uses [[Scaled Dot-Product Attention]].\n`;
    await mkdir(path.dirname(page()), { recursive: true });
    await writeFile(page(), linked);
    const cwd = process.cwd();
    process.chdir(ctx.dir);
    try { expect(await lintFixProposeCommand(1)).toBe(0); } finally { process.chdir(cwd); }
    await plainCompileStaysHeld(linked);
  });
});
