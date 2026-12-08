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
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { measureCompile, measureDelivery } from "../scripts/evidence-benchmark/evidence.js";
import type { Corpus } from "../scripts/evidence-benchmark/evidence.js";
import { gradeWithMemrank } from "../scripts/evidence-benchmark/memrank-bridge.js";
import { DEFAULT_FIXTURE, runBenchmark } from "../scripts/evidence-benchmark/run.js";
import type { BenchmarkReport } from "../scripts/evidence-benchmark/run.js";
import { summarizeArm } from "../scripts/evidence-benchmark/score.js";
import { checkGoldSpans, validateAnswers, validateBenchmark } from "../scripts/evidence-benchmark/validate.js";
import type { Arm, CaseArmResult, DeliveredContext } from "../scripts/evidence-benchmark/types.js";

const GOLD_SPAN_BUDGET_TOKENS = 400;
const AMPLE_BUDGET_TOKENS = 600;
const FIXTURE_BUDGET_TOKENS = 2000;
/** The pack's estimate carries up to one token of digit-count drift (see src/context/types.ts). */
const ESTIMATE_DRIFT_TOKENS = 1;
/** Deliberately not the system temp dir, so the test can tell a honored TMPDIR from the default. */
const DESIGNATED_TMP_PARENT = path.join(process.cwd(), "node_modules", ".cache");
const PYTHON = process.env.MEMRANK_PYTHON ?? null;
const withMemrank = PYTHON ? describe : describe.skip;
const ALL_ARMS: Arm[] = ["wiki-only", "wiki-plus-source", "direct-source"];

let fixtureReport: Promise<BenchmarkReport> | undefined;
/** The default-budget run is read-only and deterministic, so tests share one. */
function defaultReport(): Promise<BenchmarkReport> {
  fixtureReport ??= runBenchmark({ dir: DEFAULT_FIXTURE, budget: FIXTURE_BUDGET_TOKENS, arms: ALL_ARMS, python: PYTHON });
  return fixtureReport;
}

let retrievalOnlyReport: Promise<BenchmarkReport> | undefined;
/** Same run without Memrank: every answer is unknown, but compile and delivery are fully measured. */
function retrievalReport(): Promise<BenchmarkReport> {
  retrievalOnlyReport ??= runBenchmark({ dir: DEFAULT_FIXTURE, budget: FIXTURE_BUDGET_TOKENS, arms: ALL_ARMS, python: null });
  return retrievalOnlyReport;
}

function row(report: BenchmarkReport, arm: Arm, caseId: string): CaseArmResult {
  const found = report.results.find((r) => r.arm === arm && r.caseId === caseId);
  if (!found) throw new Error(`missing ${arm}/${caseId}`);
  return found;
}

describe("retrieval failure modes stay distinguishable without Memrank", () => {
  it("reports a compile miss when the wiki never held the evidence", async () => {
    const result = row(await retrievalReport(), "wiki-only", "harbor-fee-compile-miss");
    expect(result).toMatchObject({ compile: "absent", delivered: "absent", outcome: "compile_miss" });
  });

  it("reports a selection miss when the wiki holds evidence the pack did not deliver", async () => {
    const result = row(await retrievalReport(), "wiki-only", "fleet-electric-selection");
    expect(result).toMatchObject({ compile: "present", compileVia: "cited-span", delivered: "absent", outcome: "selection_miss" });
  });

  it("lets source windows recover evidence a wiki-only pack drops", async () => {
    const report = await retrievalReport();
    expect(row(report, "wiki-only", "rotterdam-capex-citation-only")).toMatchObject({ compile: "present", compileVia: "cited-span", delivered: "absent" });
    expect(row(report, "wiki-plus-source", "rotterdam-capex-citation-only")).toMatchObject({ delivered: "present", deliveredVia: "source-window" });
  });

  it("leaves a delivered case unresolved, not scored, when no answer was graded", async () => {
    expect(row(await retrievalReport(), "wiki-plus-source", "dividend-wrong-answer")).toMatchObject({ delivered: "present", answer: null, outcome: "unresolved" });
  });

  it("separates location-backed from text-only evidence in the summary", async () => {
    const wiki = (await retrievalReport()).summaries.find((s) => s.arm === "wiki-only")!;
    expect(wiki.evidenceStrength.compile).toEqual({ located: 4, textOnly: 0 });
    expect(wiki.evidenceStrength.delivered).toEqual({ located: 0, textOnly: 1 });
  });
});

withMemrank("answer outcomes graded through Memrank", () => {
  it("reports a wrong answer when the evidence was delivered", async () => {
    const result = row(await defaultReport(), "wiki-plus-source", "dividend-wrong-answer");
    expect(result).toMatchObject({ delivered: "present", deliveredVia: "source-window", answer: { score: 0, grader: "Exact" }, outcome: "answer_miss" });
  });

  it("reports full success when evidence is delivered and the answer scores 1", async () => {
    const result = row(await defaultReport(), "wiki-only", "margin-full-success");
    expect(result).toMatchObject({ delivered: "present", deliveredVia: "wiki-text", outcome: "success" });
  });

  it("scores recovered evidence a success when the answer is right", async () => {
    expect(row(await defaultReport(), "wiki-plus-source", "rotterdam-capex-citation-only").outcome).toBe("success");
  });
});

describe("footnote evidence needs the exact bytes", () => {
  it("does not count a paraphrase plus a paragraph-level citation as the footnote", async () => {
    const report = await retrievalReport();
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

describe("location-backed provenance outranks text-only across accepted variants", () => {
  const budget = { requestedTokens: 1, estimatedTokens: 1, truncated: false, trimmedSections: [] };

  it("labels compile cited-span when a page holds the text and also cites the matching line", () => {
    const corpus: Corpus = {
      wikiPages: [{ path: "wiki/concepts/a.md", content: "---\ntitle: A\n---\n\nMargin was 14.2%. ^[a.md:1-1]\n" }],
      sources: new Map([["a.md", "Margin was 14.2%.\n"]]),
    };
    const variants = [{ text: "Margin was 14.2%.", locations: [{ file: "a.md", start: 1, end: 1 }] }];
    expect(measureCompile(corpus, variants)).toEqual({ stage: "present", via: "cited-span" });
  });

  it("labels compile cited-span when only a later variant is cited, and wiki-text when none is", () => {
    const page = (body: string): Corpus => ({
      wikiPages: [{ path: "wiki/concepts/a.md", content: `---\ntitle: A\n---\n\n${body}\n` }],
      sources: new Map([["a.md", "first\nMargin is 14.2 percent.\n"]]),
    });
    const variants = [
      { text: "Margin was 14.2%.", locations: [{ file: "a.md", start: 1, end: 1 }] },
      { text: "Margin is 14.2 percent.", locations: [{ file: "a.md", start: 2, end: 2 }] },
    ];
    expect(measureCompile(page("Margin was 14.2%. Margin is 14.2 percent. ^[a.md:2-2]"), variants).via).toBe("cited-span");
    expect(measureCompile(page("Margin was 14.2%."), variants)).toEqual({ stage: "present", via: "wiki-text" });
  });

  it("labels delivery source-window when a later accepted variant is verified in a window", () => {
    const variants = [
      { text: "Margin was 14.2%.", locations: [{ file: "a.md", start: 1, end: 1 }] },
      { text: "Margin is 14.2 percent.", locations: [{ file: "a.md", start: 2, end: 2 }] },
    ];
    const context: DeliveredContext = { budget, texts: ["Margin was 14.2%."], windows: [{ file: "a.md", start: 1, end: 2, text: "x\nMargin is 14.2 percent." }] };
    expect(measureDelivery(context, variants)).toEqual({ stage: "present", via: "source-window" });
    expect(measureDelivery({ ...context, windows: [] }, variants)).toEqual({ stage: "present", via: "wiki-text" });
  });
});

describe("token-budget truncation", () => {
  it("detects a budget trim that removes the gold span from the production pack", async () => {
    const run = (budget: number) => runBenchmark({ dir: DEFAULT_FIXTURE, budget, arms: ["wiki-plus-source"], python: null });
    const ample = row(await run(AMPLE_BUDGET_TOKENS), "wiki-plus-source", "dividend-wrong-answer");
    const tight = row(await run(GOLD_SPAN_BUDGET_TOKENS), "wiki-plus-source", "dividend-wrong-answer");
    expect(ample).toMatchObject({ delivered: "present", deliveredVia: "source-window" });
    expect(ample.budget.truncated).toBe(false);
    expect(tight).toMatchObject({ delivered: "absent", outcome: "selection_miss" });
    expect(tight.budget.trimmedSections).toContain("sourceWindows");
  });
});

describe("unknown and not-applicable values are excluded, not scored", () => {
  it("keeps unknown compile, missing answers and evidence-less cases out of denominators", async () => {
    const report = await retrievalReport();
    const wiki = report.summaries.find((s) => s.arm === "wiki-only")!;
    expect(wiki.compileVisible).toMatchObject({ numerator: 4, denominator: 6 });
    expect(wiki.excluded).toMatchObject({ compileUnknown: 1, compileNotApplicable: 1, deliveryNotApplicable: 1, deliveryUnknown: 0, answerMissing: 8 });
    expect(wiki.contextDelivered.denominator).toBe(7);
    expect(wiki.answers.graded).toBe(0);
  });

  it("reports no rate for an arm with nothing measured", async () => {
    const direct = (await retrievalReport()).summaries.find((s) => s.arm === "direct-source")!;
    expect(direct.compileVisible).toEqual({ numerator: 0, denominator: 0, rate: null });
    expect(direct.excluded.deliveryUnknown).toBe(1);
    expect(row(await retrievalReport(), "direct-source", "archived-note-unknown")).toMatchObject({ delivered: "unknown", outcome: "unresolved" });
  });

  it("marks an evidence-less case not applicable for retrieval stages", async () => {
    const result = row(await retrievalReport(), "wiki-only", "buyback-unanswerable");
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

withMemrank("rubric partial credit through Memrank's Program grader", () => {
  const rubric = ["revenue excludes returns", "reserved after year end"];
  const rubricRow = (caseId: string, answer: string | null) => ({ caseId, question: "What does footnote 3 say?", gold: "(3) Revenue excludes returns reserved after year end.", rubric, answer });

  it("grades raw answer strings 1, 0.5 and 0 and leaves a missing answer unknown", async () => {
    const rows = [
      rubricRow("full", "(3) Revenue excludes returns reserved after year end."),
      rubricRow("partial", "Revenue excludes returns"),
      rubricRow("none", "Revenue includes returns"),
      rubricRow("absent", null),
    ];
    const { grades } = await gradeWithMemrank(PYTHON!, { "wiki-only": rows });
    expect(grades["wiki-only"].full).toMatchObject({ score: 1, passed: true, grader: "Program" });
    expect(grades["wiki-only"].partial).toMatchObject({ score: 0.5, passed: false, grader: "Program" });
    expect(grades["wiki-only"].none).toMatchObject({ score: 0, grader: "Program" });
    expect(grades["wiki-only"].absent).toBeNull();
  });

  it("scores the fixture's footnote case 0.5 and keeps its compile-miss outcome", async () => {
    const result = row(await defaultReport(), "wiki-only", "footnote-3-paraphrase-only");
    expect(result).toMatchObject({ compile: "absent", outcome: "compile_miss", answer: { score: 0.5, grader: "Program" } });
    expect(row(await defaultReport(), "direct-source", "footnote-3-paraphrase-only").answer?.score).toBe(1);
  });
});

withMemrank("Memrank child environment", () => {
  it("keeps its workspace in the caller's TMPDIR and does not receive other variables", async () => {
    await mkdir(DESIGNATED_TMP_PARENT, { recursive: true });
    const designated = await mkdtemp(path.join(DESIGNATED_TMP_PARENT, "evidence-benchmark-tmpdir-"));
    const previous = { TMPDIR: process.env.TMPDIR, SECRET: process.env.EVIDENCE_BENCHMARK_SECRET };
    process.env.TMPDIR = designated;
    process.env.EVIDENCE_BENCHMARK_SECRET = "leak";
    try {
      const { receipt } = await gradeWithMemrank(PYTHON!, { "wiki-only": [{ caseId: "a", question: "Q?", gold: "x", answer: "x" }] });
      expect(path.dirname(receipt.workspace)).toBe(designated);
      expect(receipt.environmentLeaked).toBe(false);
    } finally {
      if (previous.TMPDIR === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous.TMPDIR;
      delete process.env.EVIDENCE_BENCHMARK_SECRET;
      await rm(designated, { recursive: true, force: true });
    }
  });
});

describe("matched budgets", () => {
  it("keeps every arm's context estimate within the requested budget", async () => {
    for (const result of (await defaultReport()).results) {
      expect(result.budget.estimatedTokens).toBeLessThanOrEqual(result.budget.requestedTokens + ESTIMATE_DRIFT_TOKENS);
    }
  });
});

describe("gold span validation and run identity", () => {
  const caseWith = (locations: Array<{ file: string; start: number; end: number }>) => ({
    schemaVersion: 1 as const, name: "t",
    cases: [{ id: "c", category: "x", question: "q", query: "q", answerGold: "g", evidence: { text: "gold fact", locations } }],
  });
  const sources = new Map([["a.md", "first\ngold fact\n"]]);

  it("refuses an evidence spec with no locations", () => {
    expect(() => validateBenchmark(caseWith([]))).toThrow("at least one location");
  });

  it("refuses a span past the end of a present source file", () => {
    expect(() => checkGoldSpans(caseWith([{ file: "a.md", start: 2, end: 9 }]), sources)).toThrow("past the end");
  });

  it("refuses a present-source span whose lines do not hold the evidence text", () => {
    expect(() => checkGoldSpans(caseWith([{ file: "a.md", start: 1, end: 1 }]), sources)).toThrow("holds the evidence text");
  });

  it("allows a correct span and the deliberate missing-source case", () => {
    expect(() => checkGoldSpans(caseWith([{ file: "a.md", start: 2, end: 2 }]), sources)).not.toThrow();
    expect(() => checkGoldSpans(caseWith([{ file: "gone.md", start: 1, end: 1 }]), sources)).not.toThrow();
  });

  it("records a stable digest of the questions, evidence and raw answers", async () => {
    const first = (await retrievalReport()).receipt.inputsDigest;
    const again = await runBenchmark({ dir: DEFAULT_FIXTURE, budget: FIXTURE_BUDGET_TOKENS, arms: ["direct-source"], python: null });
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(again.receipt.inputsDigest).toBe(first);
  });
});

describe("Memrank version gate", () => {
  it("refuses an interpreter without memrank before importing anything version-specific", async () => {
    const bare = Bun.which("python3");
    if (!bare) return;
    const probe = Bun.spawnSync([bare, "-c", "import importlib.util,sys;sys.exit(0 if importlib.util.find_spec('memrank') is None else 1)"]);
    if (probe.exitCode !== 0) return;
    await expect(gradeWithMemrank(bare, { "wiki-only": [] })).rejects.toThrow("memrank is not installed");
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
