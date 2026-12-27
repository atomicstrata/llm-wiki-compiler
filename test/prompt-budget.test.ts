/**
 * Unit tests for the prompt-budget helper (issue #39).
 *
 * The default-case behaviour must be byte-identical to the previous
 * unbudgeted concatenation — these tests pin that contract so future
 * refactors can't accidentally drift.
 */

import { describe, it, expect, afterEach, spyOn } from "bun:test";
import {
  budgetAndNumberSource,
  buildBudgetedCombinedContent,
  resolvePromptBudgetChars,
  type SourceSlice,
  budgetSlices,
  sourceTextOf,
} from "../src/compiler/prompt-budget.js";
import { DEFAULT_PROMPT_BUDGET_CHARS } from "../src/utils/constants.js";
import * as output from "../src/utils/output.js";
import { withPromptLimit } from "../src/utils/prompt-limit.js";

const ENV_KEY = "LLMWIKI_PROMPT_BUDGET_CHARS";

afterEach(() => {
  delete process.env[ENV_KEY];
});

describe("budgetAndNumberSource", () => {
  it("prepends 1-based line numbers so line-span prompts have real anchors", () => {
    const numbered = budgetAndNumberSource("guide.md", "first\nsecond");
    expect(numbered).toContain("1 | first");
    expect(numbered).toContain("2 | second");
  });

  it("clips content past the budget so extraction never blows the prompt window", () => {
    process.env[ENV_KEY] = "10";
    const numbered = budgetAndNumberSource("guide.md", "x".repeat(500));
    expect(numbered).toContain("truncated for prompt budget");
    expect(numbered.length).toBeLessThan(500);
  });
});

describe("resolvePromptBudgetChars", () => {
  it("returns the default when env is unset", () => {
    expect(resolvePromptBudgetChars()).toBe(DEFAULT_PROMPT_BUDGET_CHARS);
  });

  it("honours a numeric env override", () => {
    process.env[ENV_KEY] = "50000";
    expect(resolvePromptBudgetChars()).toBe(50_000);
  });

  it("ignores non-numeric env values", () => {
    process.env[ENV_KEY] = "not-a-number";
    expect(resolvePromptBudgetChars()).toBe(DEFAULT_PROMPT_BUDGET_CHARS);
  });

  it("ignores zero or negative env values", () => {
    process.env[ENV_KEY] = "0";
    expect(resolvePromptBudgetChars()).toBe(DEFAULT_PROMPT_BUDGET_CHARS);
    process.env[ENV_KEY] = "-100";
    expect(resolvePromptBudgetChars()).toBe(DEFAULT_PROMPT_BUDGET_CHARS);
  });
});

describe("buildBudgetedCombinedContent", () => {
  it("default case: total under budget produces numbered-line concatenation", () => {
    const slices: SourceSlice[] = [
      { file: "a.md", content: "alpha content" },
      { file: "b.md", content: "beta content" },
    ];
    const out = buildBudgetedCombinedContent("Concept", slices);
    expect(out).toBe(
      "--- SOURCE: a.md ---\n\n1 | alpha content\n\n--- SOURCE: b.md ---\n\n1 | beta content",
    );
    expect(out).not.toContain("truncated");
  });

  it("line numbers are right-aligned based on total line count", () => {
    const content = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n");
    const slices: SourceSlice[] = [{ file: "multi.md", content }];
    const out = buildBudgetedCombinedContent("Concept", slices);
    expect(out).toContain(" 1 | line 1");
    expect(out).toContain("10 | line 10");
  });

  it("over-budget: each source is truncated to a fair share", () => {
    process.env[ENV_KEY] = "60"; // tiny budget to force truncation
    const slices: SourceSlice[] = [
      { file: "a.md", content: "X".repeat(100) },
      { file: "b.md", content: "Y".repeat(100) },
      { file: "c.md", content: "Z".repeat(100) },
    ];
    const out = buildBudgetedCombinedContent("Concept", slices);
    // perSource = floor(60 / 3) = 20. Each slice is trimmed to 20 chars + marker.
    expect(out).toContain("X".repeat(20));
    expect(out).toContain("Y".repeat(20));
    expect(out).toContain("Z".repeat(20));
    expect(out).not.toContain("X".repeat(21));
    expect(out).toContain("truncated");
  });

  it("over-budget: small source under per-share budget is preserved untrimmed", () => {
    process.env[ENV_KEY] = "60";
    const slices: SourceSlice[] = [
      { file: "small.md", content: "tiny" }, // 4 chars, under per-share = 30
      { file: "big.md", content: "Y".repeat(200) },
    ];
    const out = buildBudgetedCombinedContent("Concept", slices);
    // perSource = floor(60 / 2) = 30. Small source survives intact.
    expect(out).toContain("--- SOURCE: small.md ---\n\n1 | tiny");
    // Big source is truncated to 30 chars + marker.
    expect(out).toContain("Y".repeat(30));
    expect(out).not.toContain("Y".repeat(31));
  });

  it("preserves source order and section headers", () => {
    process.env[ENV_KEY] = "30";
    const slices: SourceSlice[] = [
      { file: "first.md", content: "A".repeat(50) },
      { file: "second.md", content: "B".repeat(50) },
    ];
    const out = buildBudgetedCombinedContent("Concept", slices);
    const firstIdx = out.indexOf("first.md");
    const secondIdx = out.indexOf("second.md");
    expect(firstIdx).toBeGreaterThanOrEqual(0);
    expect(secondIdx).toBeGreaterThan(firstIdx);
  });

  it("handles a single source larger than the budget without divide-by-zero", () => {
    process.env[ENV_KEY] = "20";
    const slices: SourceSlice[] = [{ file: "only.md", content: "X".repeat(500) }];
    const out = buildBudgetedCombinedContent("Concept", slices);
    expect(out).toContain("X".repeat(20));
    expect(out).not.toContain("X".repeat(21));
    expect(out).toContain("truncated");
  });

  it("empty slice list yields empty content (no crash)", () => {
    expect(buildBudgetedCombinedContent("Concept", [])).toBe("");
  });
});

describe("a budget smaller than what a prompt limit promises each source", () => {
  const header = "---\ntitle: A\n---";
  /** The slice of one source of `text` under a budget of 100 characters, and what was announced. */
  async function budgeted(text: string) {
    process.env.LLMWIKI_PROMPT_BUDGET_CHARS = "100";
    const status = spyOn(output, "status").mockImplementation(() => {});
    const { slices } = await withPromptLimit(100_000, async () => ({ slices: budgetSlices("Topic", [{ file: "a.md", content: text }]) }));
    const announced = status.mock.calls.map(([, message]) => message);
    status.mockRestore();
    return { slice: slices[0]!, announced };
  }

  it("cuts between characters and counts all that is missing", async () => {
    const { slice, announced } = await budgeted(`${header}\n\n${"x".repeat(497)}🚀 more text`);
    expect(sourceTextOf(slice)).toBe(`${header}\n\n${"x".repeat(497)}`);
    expect(slice.cutBytes).toBe(Buffer.byteLength("🚀 more text"));
    expect(announced).toEqual([expect.stringContaining("truncating 1 of them to at most 515 chars.")]);
  });

  it("announces no cut when the source stays whole", async () => {
    const text = `${header}\n${"x".repeat(150)}`;
    expect(await budgeted(text)).toEqual({ slice: { file: "a.md", content: text }, announced: [] });
  });
});
