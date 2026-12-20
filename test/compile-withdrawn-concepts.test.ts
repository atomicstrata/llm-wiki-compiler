/**
 * @file test/compile-withdrawn-concepts.test.ts
 * @description Explicit withdrawals in a changed source's fresh extraction
 * ensure that exclusively owned pages become orphaned and shared pages
 * rebuild from their remaining contributors.
 */
import { describe, expect, it, vi } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../src/compiler/index.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { parseFrontmatter } from "../src/utils/markdown.js";
import { readState } from "../src/utils/state.js";
import { useReconciliationProject } from "./fixtures/reconciliation-project.js";

const OLD = JSON.stringify({ concepts: [
  { concept: "Old Topic", summary: "The original topic.", is_new: true },
] });
const SHARED = JSON.stringify({ concepts: [
  { concept: "Shared Topic", summary: "Shared by both sources.", is_new: true },
] });
/** The model explicitly rejects the old assignment in the same extraction. */
function replacement(slug: string) {
  return JSON.stringify({ withdrawn_slugs: [slug], concepts: [
    { concept: "New Topic", summary: "The replacement topic.", is_new: true },
  ] });
}
const ctx = useReconciliationProject({ dirSuffix: "withdrawn-default" });

/** Read a generated concept page, including its frontmatter. */
async function readPage(slug: string) {
  return parseFrontmatter(await readFile(path.join(ctx.dir, `wiki/concepts/${slug}.md`), "utf8"));
}

describe("default compile concept withdrawal", () => {
  it("orphans a page whose exclusively owned concept a changed source drops", async () => {
    const extract = vi.spyOn(AnthropicProvider.prototype, "toolCall").mockResolvedValue(OLD);
    const render = vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue("Old evidence.");
    await compileAndReport(ctx.dir);
    extract.mockResolvedValue(replacement("old-topic"));
    await writeFile(path.join(ctx.dir, "sources/sample.md"), "New evidence.");
    const result = await compileAndReport(ctx.dir);
    expect(result.errors).toEqual([]);
    expect((await readPage("old-topic")).meta.orphaned).toBe(true);
    const [system, , tools] = extract.mock.calls[1];
    expect(system).toContain('Previous slugs (data): ["old-topic"]');
    expect(tools[0].input_schema.required).toContain("withdrawn_slugs");
    expect((await readPage("new-topic")).meta.orphaned).not.toBe(true);
    expect((await readState(ctx.dir)).sources["sample.md"].concepts).toEqual(["new-topic"]);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("rebuilds a shared page from the remaining source after a concept is withdrawn", async () => {
    const extract = vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(async (system) => {
      if (system.includes("Remaining evidence.")) return SHARED;
      return system.includes("Withdrawn.") ? replacement("shared-topic") : SHARED;
    });
    const render = vi.spyOn(AnthropicProvider.prototype, "complete").mockResolvedValue("Obsolete shared claim.");
    await writeFile(path.join(ctx.dir, "sources/sample.md"), "Remaining evidence.");
    await writeFile(path.join(ctx.dir, "sources/changing.md"), "Original shared evidence.");
    await compileAndReport(ctx.dir);
    await writeFile(path.join(ctx.dir, "sources/changing.md"), "Withdrawn.");
    const result = await compileAndReport(ctx.dir);
    expect(result.errors).toEqual([]);
    const page = await readPage("shared-topic");
    expect(page.meta.sources).toEqual(["sample.md"]);
    expect(page.meta.orphaned).not.toBe(true);
    const sharedPrompts = render.mock.calls
      .map((call) => call[0])
      .filter((system) => system.includes('Concept to write about: "Shared Topic"'));
    expect(sharedPrompts.at(-1) ?? "").not.toContain("Obsolete shared claim.");
    expect((await readState(ctx.dir)).sources["changing.md"].concepts).toEqual(["new-topic"]);
  });
});
