/**
 * @file test/concept-budget.test.ts
 * @description The explicit per-source concept budget (`--max-concepts`, SDK
 * `maxConceptsPerSource`) below the CLI, with a mocked provider (no network):
 * - with no budget the extraction request, tool schema and modifier digest are
 *   exactly the untouched default (nothing recompiles because the option exists);
 * - a budget replaces the "3-8" range, bounds the schema's `maxItems` (re-extraction
 *   included), enters the modifier digest, and is refused outside 1..20;
 * - an over-budget answer fails the compile before any page is written, never trimmed;
 * - a re-extraction counts retained and new concepts together.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { assertConceptBudget, enforceConceptBudget, MAX_CONCEPT_BUDGET, withConceptBudget } from "../src/compiler/concept-policy.js";
import { compileAndReport } from "../src/compiler/index.js";
import { promptModifiersDigest } from "../src/compiler/prompt-modifiers.js";
import { activeConceptExtractionTool, buildExtractionPrompt, CONCEPT_EXTRACTION_TOOL } from "../src/compiler/prompts.js";
import { activeReExtractionTool, reExtractionTool } from "../src/compiler/re-extraction.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { readState } from "../src/utils/state.js";
import { mocked } from "./fixtures/provider-double.js";
import { stubProvider, useEmptyExtractionProject } from "./fixtures/empty-extraction-project.js";

const { ctx, writeSource } = useEmptyExtractionProject("concept-budget");

const maxItemsOf = (tool: typeof CONCEPT_EXTRACTION_TOOL): unknown => (tool.input_schema.properties.concepts as { maxItems?: number }).maxItems;

describe("the concept budget outside a run", () => {
  it("leaves the default request, schema and digest untouched when no budget is set", () => {
    const prompt = buildExtractionPrompt("body", "");
    expect(prompt).toContain("identify 3-8 distinct");
    expect(prompt).not.toContain("Return at most");
    expect(activeConceptExtractionTool()).toBe(CONCEPT_EXTRACTION_TOOL);
    expect(activeReExtractionTool()).toBe(reExtractionTool);
    expect(maxItemsOf(CONCEPT_EXTRACTION_TOOL)).toBeUndefined();
    expect(promptModifiersDigest()).toBe("");
  });

  it("states a budget in the prompt, both schemas and the modifier digest, and drops the 3-8 range", () => {
    withConceptBudget(2, () => {
      const prompt = buildExtractionPrompt("body", "", ["prior"]);
      expect(prompt).toContain("Return at most 2 concepts.");
      expect(prompt).not.toContain("3-8");
      expect(prompt).toContain("retained and new together");
      expect(maxItemsOf(activeConceptExtractionTool())).toBe(2);
      expect(maxItemsOf(activeReExtractionTool())).toBe(2);
      expect(activeReExtractionTool().input_schema.required).toContain("withdrawn_slugs");
      expect(promptModifiersDigest()).not.toBe("");
    });
    const digests = [1, 2].map((budget) => withConceptBudget(budget, promptModifiersDigest));
    expect(digests[0]).not.toBe(digests[1]);
  });

  it.each([0, 21, 1.5, Number.NaN])("refuses the budget %s and accepts 1..%d", (value) => {
    expect(() => assertConceptBudget(value)).toThrow(`maxConceptsPerSource must be an integer from 1 to ${MAX_CONCEPT_BUDGET}`);
    expect(() => withConceptBudget(value, () => 0)).toThrow("maxConceptsPerSource");
    for (const ok of [undefined, 1, MAX_CONCEPT_BUDGET]) expect(() => assertConceptBudget(ok)).not.toThrow();
  });

  it("enforces only an explicit budget and never trims", () => {
    const three = ["a", "b", "c"];
    expect(enforceConceptBudget(three)).toBe(three);
    expect(() => withConceptBudget(2, () => enforceConceptBudget(three))).toThrow("Extraction exceeded the 2-concept budget");
    expect(withConceptBudget(3, () => enforceConceptBudget(three))).toBe(three);
  });
});

describe("compile under a concept budget", () => {
  it("fails an over-budget extraction before writing any page", async () => {
    stubProvider();
    await writeSource("a.md", "Idea One, Idea Two");
    await expect(compileAndReport(ctx.dir, { maxConceptsPerSource: 1 })).rejects.toThrow("Extraction exceeded the 1-concept budget");
    expect(await readState(ctx.dir)).toMatchObject({ sources: {} });
    await expect(readFile(path.join(ctx.dir, "wiki", "concepts", "idea-one.md"))).rejects.toThrow();
  });

  it("refuses an invalid budget before any model call", async () => {
    const calls = stubProvider();
    await expect(compileAndReport(ctx.dir, { maxConceptsPerSource: 21 })).rejects.toThrow("maxConceptsPerSource");
    expect(calls.extractions).toEqual([]);
  });

  it("counts retained and new concepts together on a re-extraction, which may withdraw to fit", async () => {
    const calls = stubProvider();
    await writeSource("a.md", "Idea One, Idea Two");
    await compileAndReport(ctx.dir);
    calls.extractions.length = 0;
    mocked(AnthropicProvider.prototype.toolCall).mockImplementationOnce(async (system) => {
      calls.extractions.push(system);
      return JSON.stringify({ withdrawn_slugs: [], concepts: ["Idea One", "Idea Two"].map((concept) => ({ concept, summary: `${concept}.`, is_new: false })) });
    });
    await expect(compileAndReport(ctx.dir, { maxConceptsPerSource: 1 })).rejects.toThrow("Extraction exceeded the 1-concept budget");
    expect(calls.extractions[0]).toContain("retained and new together");
    mocked(AnthropicProvider.prototype.toolCall).mockImplementationOnce(async () =>
      JSON.stringify({ withdrawn_slugs: ["idea-two"], concepts: [{ concept: "Idea One", summary: "Idea One.", is_new: false }] }));
    const fitted = await compileAndReport(ctx.dir, { maxConceptsPerSource: 1 });
    expect(fitted.errors).toEqual([]);
    expect((await readState(ctx.dir)).sources["a.md"]!.concepts).toEqual(["idea-one"]);
  });
});
