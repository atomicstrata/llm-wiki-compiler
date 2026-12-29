/**
 * @file test/extraction-fingerprint-interaction.test.ts
 * @description The extraction reuse fingerprint depends on two independent
 * inputs: the extraction route's identity (a dedicated model and endpoint) and
 * the active per-source concept budget. Changing either one alone changes the
 * fingerprint, so a stored snapshot made under the other setting is not
 * reused; restoring both restores the original fingerprint, and the two
 * changes do not collide with each other. A key is never part of it. The
 * extraction tool schema is its own input: the digest is rebuilt from the real
 * prompt, identity and schema, so a fingerprint that ignored the schema would
 * not match even though the prompt text still reflects the budget.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { withConceptBudget } from "../src/compiler/concept-policy.js";
import { extractionFingerprint, extractionSourceHash } from "../src/compiler/extraction-snapshot.js";
import { activeConceptExtractionTool, buildExtractionPrompt, PROMPT_VERSION } from "../src/compiler/prompts.js";
import { extractionProviderIdentity } from "../src/utils/extraction-provider.js";
import { restoreEnv, stubEnv } from "./stubs.js";

afterEach(() => restoreEnv());

/** Select the dedicated extraction route (all three settings, as the route requires). */
function routeTo(model: string, key = "key-one"): void {
  stubEnv("LLMWIKI_EXTRACTION_MODEL", model);
  stubEnv("LLMWIKI_EXTRACTION_BASE_URL", "http://127.0.0.1:9/v1");
  stubEnv("LLMWIKI_EXTRACTION_API_KEY", key);
}

describe("extraction fingerprint: provider identity and concept budget", () => {
  it("changes with the extraction route alone", () => {
    const baseline = extractionFingerprint();
    routeTo("small-model");
    const routed = extractionFingerprint();
    expect(routed).not.toBe(baseline);
    routeTo("other-model");
    expect(extractionFingerprint()).not.toBe(routed);
  });

  it("changes with the concept budget alone, per budget value", () => {
    const baseline = extractionFingerprint();
    const budgeted = withConceptBudget(5, () => extractionFingerprint());
    expect(budgeted).not.toBe(baseline);
    expect(withConceptBudget(6, () => extractionFingerprint())).not.toBe(budgeted);
    expect(extractionFingerprint()).toBe(baseline);
  });

  it("differs when both change, from each change alone, and returns to the baseline when both are cleared", () => {
    const baseline = extractionFingerprint();
    const budgetOnly = withConceptBudget(5, () => extractionFingerprint());
    routeTo("small-model");
    const routeOnly = extractionFingerprint();
    const both = withConceptBudget(5, () => extractionFingerprint());
    expect(new Set([baseline, budgetOnly, routeOnly, both]).size).toBe(4);
    stubEnv("LLMWIKI_EXTRACTION_MODEL", undefined);
    stubEnv("LLMWIKI_EXTRACTION_BASE_URL", undefined);
    stubEnv("LLMWIKI_EXTRACTION_API_KEY", undefined);
    expect(extractionFingerprint()).toBe(baseline);
  });

  it("ignores the route's key", () => {
    routeTo("small-model", "key-one");
    const first = extractionFingerprint();
    routeTo("small-model", "key-two");
    expect(extractionFingerprint()).toBe(first);
  });

  it("includes the extraction tool schema, rebuilt independently of the prompt text", () => {
    const rebuilt = (): string => extractionSourceHash(JSON.stringify([
      PROMPT_VERSION, ...extractionProviderIdentity(), buildExtractionPrompt("", ""), activeConceptExtractionTool(),
    ]));
    expect(extractionFingerprint()).toBe(rebuilt());
    withConceptBudget(5, () => {
      expect(JSON.stringify(activeConceptExtractionTool())).toContain("maxItems");
      expect(extractionFingerprint()).toBe(rebuilt());
    });
  });
});
