/**
 * Approving a `compile --review` or policy-held proposal must not overwrite a concept
 * page that was edited, replaced, created or deleted after the proposal was staged.
 * Every case drives the real compile and the real single or batch approve path.
 */
import { describe, it, expect, beforeEach, vi } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates } from "../src/compiler/candidates.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";
import { approveVia, conceptPage, holdLowConfidence, stubProvider, type Via } from "./fixtures/review-target-approve.js";

const ctx = useCompileProject({ dirSuffix: "review-target-observation", sourceContent: "# Sample\n\nAlpha is described here." });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const OLD = "---\ntitle: Alpha\n---\nOriginal text.\n";
const EDITED = "---\ntitle: Alpha\n---\nAn edit made after the proposal.\n";
const REPLACED = "---\ntitle: Alpha\nsummary: other\n---\nA different page entirely.\n";
const page = () => conceptPage(ctx.dir, "alpha");

type Mode = "forced" | "policy";

/** Stage one proposal for `alpha`, returning its candidate id. */
async function stage(mode: Mode): Promise<string> {
  stubProvider([{ concept: "Alpha", confidence: 0.2 }]);
  if (mode === "policy") await holdLowConfidence(ctx.dir);
  const result = await compileAndReport(ctx.dir, mode === "forced" ? { review: true } : {});
  return result.candidates![0]!;
}

const approve = (via: Via, id: string) => approveVia(ctx.dir, via, id);

/** A page state before staging, and what happens to it afterwards. */
const SCENARIOS: [string, string | null, (() => Promise<void>) | null, string | null][] = [
  ["edited after staging", OLD, () => writeFile(page(), EDITED), EDITED],
  ["replaced after staging", OLD, () => writeFile(page(), REPLACED), REPLACED],
  ["created after an absent observation", null, () => writeFile(page(), EDITED), EDITED],
  ["deleted after staging", OLD, () => rm(page()), null],
];

describe.each(["forced", "policy"] as Mode[])("%s review proposal", mode => {
  describe.each(["single", "batch"] as Via[])("approved via %s", via => {
    it.each(SCENARIOS)("refuses a page %s and keeps the page and candidate", async (_n, before, mutate, after) => {
      if (before !== null) await writeFile(page(), before);
      const id = await stage(mode);
      await mutate!();
      expect(await approve(via, id)).toBe(false);
      if (after === null) expect(existsSync(page())).toBe(false);
      else expect(await readFile(page(), "utf8")).toBe(after);
      expect((await listCandidates(ctx.dir)).map(c => c.id)).toEqual([id]);
    });

    it.each([["an existing", OLD], ["an absent", null]])("still approves when %s page is unchanged", async (_n, before) => {
      if (before !== null) await writeFile(page(), before);
      const id = await stage(mode);
      expect(await approve(via, id)).toBe(true);
      expect(await readFile(page(), "utf8")).toContain("Generated page body");
      expect(await listCandidates(ctx.dir)).toEqual([]);
    });
  });
});

describe("recovery after a refused approval", () => {
  it.each(["forced", "policy"] as Mode[])("compile --review replaces a stale %s proposal, unchanged source included, and approves", async mode => {
    await writeFile(page(), OLD);
    const first = await stage(mode);
    await writeFile(page(), EDITED);
    expect(await approve("single", first)).toBe(false);
    const again = await compileAndReport(ctx.dir, { review: true });
    expect(again.candidates).toEqual([first]);
    expect(await readFile(page(), "utf8")).toBe(EDITED);
    expect(await approve("single", first)).toBe(true);
    expect(await readFile(page(), "utf8")).toContain("Generated page body");
  });

  it("does not re-extract an unchanged source while its proposal is still current", async () => {
    await writeFile(page(), OLD);
    await stage("policy");
    const again = await compileAndReport(ctx.dir, {});
    expect(again.compiled).toBe(0);
  });

  it("a plain compile never publishes over the edit that made a policy-held proposal stale", async () => {
    await writeFile(page(), OLD);
    const id = await stage("policy");
    await writeFile(page(), EDITED);
    vi.restoreAllMocks();
    stubProvider([{ concept: "Alpha", confidence: 0.9 }]); // a re-extraction would no longer trip the hold
    await compileAndReport(ctx.dir, {});
    expect(await readFile(page(), "utf8")).toBe(EDITED);
    expect((await listCandidates(ctx.dir)).map(c => c.id)).toEqual([id]);
  });
});
