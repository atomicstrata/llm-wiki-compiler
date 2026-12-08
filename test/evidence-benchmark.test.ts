/**
 * Tests for the offline evidence-survival benchmark (scripts/evidence-benchmark).
 *
 * Answer grading runs through the published `memrank==0.6.3` package. Tests that
 * need it run when MEMRANK_PYTHON points at an interpreter that has it installed
 * (see scripts/evidence-benchmark/README.md) and are skipped otherwise; every
 * other test runs without Python.
 *
 * They run the harness over the checked-in synthetic fixture and pin that the
 * compile miss, selection miss, answer miss and full success stay
 * distinguishable; that the production context pack is exercised and a token
 * budget truncation that removes the gold span is detected; and that unknown or
 * not-applicable measurements are excluded from metrics instead of scored.
 */
import { describe, it, expect } from "bun:test";
import { measureCompile, measureDelivery } from "../scripts/evidence-benchmark/evidence.js";
import type { Corpus } from "../scripts/evidence-benchmark/evidence.js";
import { gradeWithMemrank } from "../scripts/evidence-benchmark/memrank-bridge.js";
import { DEFAULT_FIXTURE, runBenchmark } from "../scripts/evidence-benchmark/run.js";
import type { BenchmarkReport } from "../scripts/evidence-benchmark/run.js";
import { summarizeArm } from "../scripts/evidence-benchmark/score.js";
import { validateAnswers, validateBenchmark } from "../scripts/evidence-benchmark/validate.js";
import type { Arm, CaseArmResult, DeliveredContext } from "../scripts/evidence-benchmark/types.js";

const GOLD_SPAN_BUDGET_TOKENS = 400;
const AMPLE_BUDGET_TOKENS = 600;
const FIXTURE_BUDGET_TOKENS = 2000;
/** The pack's estimate carries up to one token of digit-count drift (see src/context/types.ts). */
const ESTIMATE_DRIFT_TOKENS = 1;
const PYTHON = process.env.MEMRANK_PYTHON ?? null;
const withMemrank = PYTHON ? describe : describe.skip;
const ALL_ARMS: Arm[] = ["wiki-only", "wiki-plus-source", "direct-source"];

let fixtureReport: Promise<BenchmarkReport> | undefined;
/** The default-budget run is read-only and deterministic, so tests share one. */
function defaultReport(): Promise<BenchmarkReport> {
  fixtureReport ??= runBenchmark({ dir: DEFAULT_FIXTURE, budget: FIXTURE_BUDGET_TOKENS, arms: ALL_ARMS, python: PYTHON });
  return fixtureReport;
}

function row(report: BenchmarkReport, arm: Arm, caseId: string): CaseArmResult {
  const found = report.results.find((r) => r.arm === arm && r.caseId === caseId);
  if (!found) throw new Error(`missing ${arm}/${caseId}`);
  return found;
}

withMemrank("failure modes stay distinguishable", () => {
  it("reports a compile miss when the wiki never held the evidence", async () => {
    const result = row(await defaultReport(), "wiki-only", "harbor-fee-compile-miss");
    expect(result).toMatchObject({ compile: "absent", delivered: "absent", outcome: "compile_miss" });
  });

  it("reports a selection miss when the wiki holds evidence the pack did not deliver", async () => {
    const result = row(await defaultReport(), "wiki-only", "fleet-electric-selection");
    expect(result).toMatchObject({ compile: "present", compileVia: "wiki-text", delivered: "absent", outcome: "selection_miss" });
  });

  it("reports a wrong answer when the evidence was delivered", async () => {
    const result = row(await defaultReport(), "wiki-plus-source", "dividend-wrong-answer");
    expect(result).toMatchObject({ delivered: "present", deliveredVia: "source-window", answer: { score: 0, grader: "Exact" }, outcome: "answer_miss" });
  });

  it("reports full success when evidence is delivered and the answer scores 1", async () => {
    const result = row(await defaultReport(), "wiki-only", "margin-full-success");
    expect(result).toMatchObject({ delivered: "present", deliveredVia: "wiki-text", outcome: "success" });
  });

  it("lets source windows recover evidence a wiki-only pack drops", async () => {
    const report = await defaultReport();
    expect(row(report, "wiki-only", "rotterdam-capex-citation-only").outcome).toBe("selection_miss");
    expect(row(report, "wiki-plus-source", "rotterdam-capex-citation-only").outcome).toBe("success");
  });
});

describe("footnote evidence needs the exact bytes", () => {
  it("does not count a paraphrase plus a paragraph-level citation as the footnote", async () => {
    const report = await defaultReport();
    expect(row(report, "wiki-plus-source", "footnote-3-paraphrase-only")).toMatchObject({ compile: "absent", delivered: "absent" });
    expect(row(report, "direct-source", "footnote-3-paraphrase-only")).toMatchObject({ delivered: "present", deliveredVia: "source-window" });
  });

  it("requires the footnote number and the cited location together", () => {
    const evidence = [{ text: "(3) Revenue excludes returns.", locations: [{ file: "a.md", start: 9, end: 9 }] }];
    const window = (file: string, text: string): DeliveredContext => ({
      texts: [], windows: [{ file, start: 8, end: 10, text }],
      budget: { requestedTokens: 1, estimatedTokens: 1, truncated: false, trimmedSections: [] },
    });
    expect(measureDelivery(window("a.md", "above\n(3) Revenue excludes returns.\nbelow"), evidence).stage).toBe("present");
    expect(measureDelivery(window("a.md", "above\nRevenue excludes returns.\nbelow"), evidence).stage).toBe("absent");
    expect(measureDelivery(window("b.md", "above\n(3) Revenue excludes returns.\nbelow"), evidence).stage).toBe("absent");
  });
});

describe("evidence must sit inside the intersecting expected lines", () => {
  const evidence = [{ text: "gold fact", locations: [{ file: "sample.md", start: 2, end: 2 }] }];
  const budget = { requestedTokens: 1, estimatedTokens: 1, truncated: false, trimmedSections: [] };

  it("does not deliver a window whose matching text is only on a line outside the expected one", () => {
    const context: DeliveredContext = { texts: [], budget, windows: [{ file: "sample.md", start: 1, end: 2, text: "gold fact\nother line" }] };
    expect(measureDelivery(context, evidence).stage).toBe("absent");
  });

  it("delivers the same window when the text is on the expected line", () => {
    const context: DeliveredContext = { texts: [], budget, windows: [{ file: "sample.md", start: 1, end: 2, text: "other line\ngold fact" }] };
    expect(measureDelivery(context, evidence).stage).toBe("present");
  });

  it("does not count a cited span whose matching text is only on a line outside the expected one", () => {
    const corpus: Corpus = {
      wikiPages: [{ path: "wiki/concepts/p.md", content: "---\ntitle: P\n---\n\nA claim. ^[sample.md:1-2]\n" }],
      sources: new Map([["sample.md", "gold fact\nother line\n"]]),
    };
    expect(measureCompile(corpus, evidence).stage).toBe("absent");
    corpus.sources.set("sample.md", "other line\ngold fact\n");
    expect(measureCompile(corpus, evidence)).toEqual({ stage: "present", via: "cited-span" });
  });
});

withMemrank("token-budget truncation", () => {
  it("detects a budget trim that removes the gold span from the production pack", async () => {
    const run = (budget: number) => runBenchmark({ dir: DEFAULT_FIXTURE, budget, arms: ["wiki-plus-source"], python: PYTHON });
    const ample = row(await run(AMPLE_BUDGET_TOKENS), "wiki-plus-source", "dividend-wrong-answer");
    const tight = row(await run(GOLD_SPAN_BUDGET_TOKENS), "wiki-plus-source", "dividend-wrong-answer");
    expect(ample).toMatchObject({ delivered: "present", outcome: "answer_miss" });
    expect(ample.budget.truncated).toBe(false);
    expect(tight).toMatchObject({ delivered: "absent", outcome: "selection_miss" });
    expect(tight.budget.trimmedSections).toContain("sourceWindows");
  });
});

describe("unknown and not-applicable values are excluded, not scored", () => {
  it("keeps unknown compile, missing answers and evidence-less cases out of denominators", async () => {
    const report = await defaultReport();
    const wiki = report.summaries.find((s) => s.arm === "wiki-only")!;
    expect(wiki.compileVisible).toMatchObject({ numerator: 4, denominator: 6 });
    expect(wiki.excluded).toMatchObject({ compileUnknown: 1, compileNotApplicable: 1, deliveryNotApplicable: 1, deliveryUnknown: 0, answerMissing: PYTHON ? 1 : 8 });
    expect(wiki.contextDelivered.denominator).toBe(7);
    expect(wiki.answers.graded).toBe(PYTHON ? 7 : 0);
  });

  it("reports no rate for an arm with nothing measured", async () => {
    const direct = (await defaultReport()).summaries.find((s) => s.arm === "direct-source")!;
    expect(direct.compileVisible).toEqual({ numerator: 0, denominator: 0, rate: null });
    expect(direct.excluded.deliveryUnknown).toBe(1);
    expect(row(await defaultReport(), "direct-source", "archived-note-unknown")).toMatchObject({ delivered: "unknown", outcome: "unresolved" });
  });

  it("marks an evidence-less case not applicable for retrieval stages", async () => {
    const result = row(await defaultReport(), "wiki-only", "buyback-unanswerable");
    expect(result).toMatchObject({ compile: "not_applicable", delivered: "not_applicable" });
  });

  it("marks compile unknown when the cited source cannot be read", () => {
    const corpus: Corpus = { wikiPages: [], sources: new Map() };
    const variants = [{ text: "x", locations: [{ file: "missing.md", start: 1, end: 1 }] }];
    expect(measureCompile(corpus, variants).stage).toBe("unknown");
  });
});

describe("input validation", () => {
  it("rejects a wrong schema version and duplicate answers", () => {
    expect(() => validateBenchmark({ schemaVersion: 2, name: "x", cases: [] })).toThrow("schemaVersion");
    const receipt = { kind: "authored-synthetic", note: "" };
    const answers = { schemaVersion: 1, receipt, answers: [
      { caseId: "a", arm: "wiki-only", answer: "x" },
      { caseId: "a", arm: "wiki-only", answer: "y" },
    ] };
    expect(() => validateAnswers(answers)).toThrow("duplicate answer");
  });
});

withMemrank("real Memrank evaluation and grading", () => {
  const rows = [
    { caseId: "right", question: "Q1?", gold: "14.2% of net revenue", answer: "14.2% of net revenue" },
    { caseId: "wrong", question: "Q2?", gold: "$3.4 million", answer: "$9 million" },
    { caseId: "none", question: "Q3?", gold: "z", answer: null },
  ];

  it("drives a Memrank run and grades recorded answers against the frozen gold", async () => {
    const { grades, receipt } = await gradeWithMemrank(PYTHON!, { "wiki-only": rows });
    expect(grades["wiki-only"].right).toMatchObject({ score: 1, passed: true, grader: "Exact" });
    expect(grades["wiki-only"].wrong).toMatchObject({ score: 0, passed: false, text: "$9 million" });
    expect(grades["wiki-only"].none).toBeNull();
    expect(receipt.memrankVersion).toBe("0.6.3");
    expect(receipt.runs["wiki-only"]).toMatchObject({ questionsCreated: 2, ask: 2, graded: 2, noAnswer: 1 });
  });
});

describe("matched budgets", () => {
  it("keeps every arm's context estimate within the requested budget", async () => {
    for (const result of (await defaultReport()).results) {
      expect(result.budget.estimatedTokens).toBeLessThanOrEqual(result.budget.requestedTokens + ESTIMATE_DRIFT_TOKENS);
    }
  });
});

describe("CLI", () => {
  it("prints a machine-readable report offline", async () => {
    const proc = Bun.spawn(["bun", "scripts/evidence-benchmark/run.ts", "--json", "--no-memrank", "--arms", "direct-source"], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    expect(JSON.parse(out).summaries[0].arm).toBe("direct-source");
  });
});
