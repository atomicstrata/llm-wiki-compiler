/**
 * CLI tests for the `llmwiki context` partial-match fallback.
 *
 * A plain question carries stop words and a trailing "?", so the strict
 * every-token search matches nothing and the pack used to come back empty.
 * These tests run the built CLI and pin: the fallback finds the right page,
 * the pack says the match is partial and scores it below a strict hit,
 * unrelated questions (including ones that share a common word) stay empty,
 * odd prompts do not crash, a strict hit is untouched, and the pack tells the
 * caller that cited source text is available with `--include-sources`.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import os from "os";
import path from "path";
import { runContextJson } from "./fixtures/context-cli-helpers.js";
import { QUESTIONS, UNRELATED_CONTROLS, seedPartialMatchWiki } from "./fixtures/partial-match-wiki.js";

/** Lowest score a strict body match earns; a partial match must stay below it. */
const STRICT_BODY_SCORE = 0.3;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "context-partial-"));
  await seedPartialMatchWiki(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const primaries = (pack: Record<string, unknown>): Array<Record<string, unknown>> =>
  pack.primary as Array<Record<string, unknown>>;
const warningCodes = (pack: Record<string, unknown>): string[] =>
  (pack.warnings as Array<{ code: string }>).map((w) => w.code);
const actionCommands = (pack: Record<string, unknown>): string[] =>
  (pack.suggestedActions as Array<{ command: string | null }>).map((a) => a.command ?? "");

describe("context partial-match fallback (CLI)", () => {
  for (const { question, pageId } of QUESTIONS) {
    it(`finds ${pageId} for "${question}"`, async () => {
      const pack = await runContextJson(root, question);
      expect(primaries(pack)[0]?.id).toBe(pageId);
    });
  }

  it("marks the pack partial and scores it below a strict match", async () => {
    const pack = await runContextJson(root, QUESTIONS[0].question);
    expect(warningCodes(pack)).toContain("partial-match");
    for (const page of primaries(pack)) {
      expect(page.score as number).toBeLessThan(STRICT_BODY_SCORE);
      expect(page.score as number).toBeGreaterThan(0);
    }
  });

  it("returns an empty pack for every unrelated control, even ones sharing a common word", async () => {
    const hits: string[] = [];
    for (const question of UNRELATED_CONTROLS) {
      const pack = await runContextJson(root, question);
      if (primaries(pack).length > 0) hits.push(question);
      expect(warningCodes(pack)).not.toContain("partial-match");
    }
    expect(hits).toEqual([]);
  });

  it("leaves a strict match untouched: no partial warning, a full-strength score", async () => {
    const pack = await runContextJson(root, "median wage");
    expect(warningCodes(pack)).not.toContain("partial-match");
    expect(primaries(pack)[0]?.score as number).toBeGreaterThanOrEqual(STRICT_BODY_SCORE);
  });

  it("returns an empty pack, without crashing, for function words only", async () => {
    const pack = await runContextJson(root, "what is the of and?");
    expect(primaries(pack)).toEqual([]);
  });

  it("returns an empty pack, without crashing, for a prompt in a language without spaces", async () => {
    const pack = await runContextJson(root, "软件开发人员的工资中位数是多少？");
    expect(primaries(pack)).toEqual([]);
  });

  it("names --include-sources when cited pages carry no source text", async () => {
    const pack = await runContextJson(root, QUESTIONS[0].question);
    expect(actionCommands(pack).some((c) => c.includes("--include-sources"))).toBe(true);
  });

  it("does not suggest --include-sources when it was already used", async () => {
    const pack = await runContextJson(root, QUESTIONS[0].question, ["--include-sources"]);
    expect(actionCommands(pack).some((c) => c.includes("--include-sources"))).toBe(false);
  });
});
