/**
 * Regression tests: `eval history --n`, `eval judgements --n` and
 * `eval judgements --score` reject values that are not valid counts or scores,
 * instead of silently showing the wrong runs or judgements.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { evalHistoryCommand, evalJudgementsCommand } from "../src/commands/eval.js";

let root = "";
let previousCwd = "";

function report(mark: string): string {
  return JSON.stringify({
    suite: "fast", timestamp: mark, health: { score: 90 },
    citationCoverage: { coveragePercent: 80, precisionPercent: 100 },
    sourceUtilization: { utilizationRate: 0.5, totalSources: 2, warnings: [] },
    citationDepth: { claimLevelRate: 0.5 },
  });
}

function judgement(i: number, score: number): string {
  return JSON.stringify({
    claimHash: `h${i}`, pageSlug: `p${i}`, citedFile: "f.md", lineStart: 1, lineEnd: 2,
    claimText: `c${i}`, spanText: "s", score, reason: "r", model: "m", timestamp: "t",
  });
}

async function capture(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
  try {
    await run();
  } finally {
    console.log = original;
  }
  return lines.join("\n");
}

beforeEach(async () => {
  previousCwd = process.cwd();
  root = await mkdtemp(path.join(tmpdir(), "llmwiki-eval-count-"));
  await mkdir(path.join(root, ".llmwiki", "eval"), { recursive: true });
  await writeFile(
    path.join(root, ".llmwiki", "eval", "history.jsonl"),
    ["run1", "run2", "run3", "run4", "run5"].map(report).join("\n") + "\n",
  );
  await writeFile(
    path.join(root, ".llmwiki", "eval", "citation-cache.jsonl"),
    [1, 2, 0, 1, 2].map((score, i) => judgement(i + 1, score)).join("\n") + "\n",
  );
  process.chdir(root);
});

afterEach(async () => {
  process.chdir(previousCwd);
  await rm(root, { recursive: true, force: true });
});

describe("eval history --n", () => {
  it("shows the last N runs for a valid count", async () => {
    const out = await capture(() => evalHistoryCommand({ n: "2", out: "json" }));
    expect(JSON.parse(out).map((r: { timestamp: string }) => r.timestamp)).toEqual(["run4", "run5"]);
  });

  it("defaults to the last 10 runs", async () => {
    const out = await capture(() => evalHistoryCommand({ out: "json" }));
    expect(JSON.parse(out)).toHaveLength(5);
  });

  it.each(["abc", "-1", "0", "2.5", "2abc", ""])("rejects %j instead of showing the wrong runs", async (n) => {
    await expect(evalHistoryCommand({ n, out: "json" })).rejects.toThrow("--n must be a positive integer");
  });
});

describe("eval judgements --n and --score", () => {
  it("limits and filters for valid values", async () => {
    const limited = JSON.parse(await capture(() => evalJudgementsCommand({ n: "2", out: "json" })));
    expect(limited.map((j: { pageSlug: string }) => j.pageSlug)).toEqual(["p1", "p2"]);
    const scored = JSON.parse(await capture(() => evalJudgementsCommand({ score: "1", out: "json" })));
    expect(scored.map((j: { pageSlug: string }) => j.pageSlug)).toEqual(["p1", "p4"]);
  });

  it.each(["abc", "-1", "0", "2.5"])("rejects --n %j", async (n) => {
    await expect(evalJudgementsCommand({ n, out: "json" })).rejects.toThrow("--n must be a positive integer");
  });

  it.each(["abc", "1x", "3", "-1"])("rejects --score %j", async (score) => {
    await expect(evalJudgementsCommand({ score, out: "json" })).rejects.toThrow("--score must be 0, 1 or 2");
  });
});
