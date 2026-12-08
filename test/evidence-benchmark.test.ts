/**
 * Tests for the offline evidence-survival benchmark (scripts/evidence-benchmark).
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
import { DEFAULT_FIXTURE, runBenchmark } from "../scripts/evidence-benchmark/run.js";
import type { BenchmarkReport } from "../scripts/evidence-benchmark/run.js";
import { summarizeArm } from "../scripts/evidence-benchmark/score.js";
import { validateAnswers, validateBenchmark } from "../scripts/evidence-benchmark/validate.js";
import type { Arm, CaseArmResult, DeliveredContext } from "../scripts/evidence-benchmark/types.js";

const GOLD_SPAN_BUDGET_TOKENS = 400;
const AMPLE_BUDGET_TOKENS = 600;
const FIXTURE_BUDGET_TOKENS = 2000;

let fixtureReport: Promise<BenchmarkReport> | undefined;
/** The default-budget run is read-only and deterministic, so tests share one. */
function defaultReport(): Promise<BenchmarkReport> {
  fixtureReport ??= runBenchmark({ dir: DEFAULT_FIXTURE, budget: FIXTURE_BUDGET_TOKENS, arms: ["wiki-only", "wiki-plus-source", "direct-source"] });
  return fixtureReport;
}

function row(report: BenchmarkReport, arm: Arm, caseId: string): CaseArmResult {
  const found = report.results.find((r) => r.arm === arm && r.caseId === caseId);
  if (!found) throw new Error(`missing ${arm}/${caseId}`);
  return found;
}

describe("failure modes stay distinguishable", () => {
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
    expect(result).toMatchObject({ delivered: "present", deliveredVia: "source-window", answerScore: 0, outcome: "answer_miss" });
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
    expect(measureDelivery(window("a.md", "(3) Revenue excludes returns."), evidence).stage).toBe("present");
    expect(measureDelivery(window("a.md", "Revenue excludes returns."), evidence).stage).toBe("absent");
    expect(measureDelivery(window("b.md", "(3) Revenue excludes returns."), evidence).stage).toBe("absent");
  });
});

describe("token-budget truncation", () => {
  it("detects a budget trim that removes the gold span from the production pack", async () => {
    const run = (budget: number) => runBenchmark({ dir: DEFAULT_FIXTURE, budget, arms: ["wiki-plus-source"] });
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
    expect(wiki.excluded).toMatchObject({ compileUnknown: 1, compileNotApplicable: 1, deliveryNotApplicable: 1, answerMissing: 1 });
    expect(wiki.contextDelivered.denominator).toBe(7);
    expect(wiki.answers.authored.graded).toBe(7);
  });

  it("reports no rate for an arm with nothing measured", async () => {
    const direct = (await defaultReport()).summaries.find((s) => s.arm === "direct-source")!;
    expect(direct.compileVisible).toEqual({ numerator: 0, denominator: 0, rate: null });
    expect(row(await defaultReport(), "direct-source", "archived-note-unknown")).toMatchObject({ delivered: "unknown", outcome: "unresolved" });
  });

  it("marks an evidence-less case not applicable for retrieval stages", async () => {
    const result = row(await defaultReport(), "wiki-only", "buyback-unanswerable");
    expect(result).toMatchObject({ compile: "not_applicable", delivered: "not_applicable", outcome: "success" });
  });

  it("marks compile unknown when the cited source cannot be read", () => {
    const corpus: Corpus = { wikiPages: [], sources: new Map() };
    const variants = [{ text: "x", locations: [{ file: "missing.md", start: 1, end: 1 }] }];
    expect(measureCompile(corpus, variants).stage).toBe("unknown");
  });

  it("averages authored and judge grades separately", () => {
    const budget = { requestedTokens: 1, estimatedTokens: 1, truncated: false, trimmedSections: [] };
    const base = { arm: "wiki-only" as const, category: "c", compile: "present" as const, compileVia: null, delivered: "present" as const, deliveredVia: null, outcome: "success" as const, unresolvedReason: null, budget };
    const rows: CaseArmResult[] = [
      { ...base, caseId: "a", answerScore: 1, answerSource: "authored" },
      { ...base, caseId: "b", answerScore: 0, answerSource: "judge" },
    ];
    const summary = summarizeArm("wiki-only", rows);
    expect(summary.answers.authored).toEqual({ graded: 1, mean: 1 });
    expect(summary.answers.judge).toEqual({ graded: 1, mean: 0 });
  });
});

describe("input validation", () => {
  it("rejects a wrong schema version and duplicate answers", () => {
    expect(() => validateBenchmark({ schemaVersion: 2, name: "x", cases: [] })).toThrow("schemaVersion");
    const answers = { schemaVersion: 1, receipt: {}, answers: [
      { caseId: "a", arm: "wiki-only", score: 1, source: "authored" },
      { caseId: "a", arm: "wiki-only", score: 0, source: "judge" },
    ] };
    expect(() => validateAnswers(answers)).toThrow("duplicate answer");
  });
});

describe("CLI", () => {
  it("prints a machine-readable report offline", async () => {
    const proc = Bun.spawn(["bun", "scripts/evidence-benchmark/run.ts", "--json", "--arms", "direct-source"], { stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(0);
    expect(JSON.parse(out).summaries[0].arm).toBe("direct-source");
  });
});
