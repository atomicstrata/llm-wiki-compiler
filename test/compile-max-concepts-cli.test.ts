/**
 * Exercises `llmwiki compile --max-concepts <n>` through the built CLI against
 * a mocked provider. The flag only exposes the SDK's existing explicit budget
 * (`maxConceptsPerSource`), so these cases pin the CLI binding, not the budget
 * machinery itself (covered by test/concept-policy.test.ts and the batch
 * twins):
 * - the transmitted extraction prompt and tool schema state the chosen budget,
 *   and changing or clearing it recompiles while repeating it does not;
 * - an extraction result over the budget fails before page generation and
 *   writes no page, rather than being trimmed to fit;
 * - malformed or out-of-range values, and `--report` combinations, are refused
 *   before any model request.
 */
import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { mockClaudeEnv, stubCannedCompile, useAimockLifecycle, type MockClaudeHandle } from "./fixtures/aimock-helper.js";
import { expectCLIExit, runCLI } from "./fixtures/run-cli.js";

const aimock = useAimockLifecycle("max-concepts");
const CLI_CASE_TIMEOUT_MS = 180_000;
const PAGE = "wiki/concepts/budget-concept.md";

/** The requests a CLI run sent, serialized, after asserting its exit code. */
async function compileRequests(handle: MockClaudeHandle, cwd: string, flags: string[], exitCode: number): Promise<string> {
  const before = handle.mock.getRequests().length;
  expectCLIExit(await runCLI(["compile", ...flags], cwd, mockClaudeEnv(handle)), exitCode);
  return JSON.stringify(handle.mock.getRequests().slice(before));
}

/** Stub an extraction that names two concepts, whatever budget was requested. */
function stubOversizedExtraction(handle: MockClaudeHandle): void {
  const concepts = ["Budget Concept", "Extra Concept"].map(concept => ({ concept, summary: `${concept}.`, is_new: true }));
  handle.mock.onToolCall("extract_concepts", { toolCalls: [{ name: "extract_concepts", arguments: { concepts } }] });
  handle.mock.onMessage(/.*/, { content: "Page body that must not be written." });
}

describe("compile --max-concepts", () => {
  it("states the budget in prompt and schema, and treats it as a recompile input", async () => {
    const handle = await aimock.start();
    stubCannedCompile(handle, "Budget Concept");
    const cwd = await aimock.makeWorkspace("# Budget Concept\n\nOne central topic.\n");
    const budgeted = await compileRequests(handle, cwd, ["--max-concepts", "1"], 0);
    expect(budgeted).toContain("Return at most 1 concepts");
    expect(budgeted).toContain('"maxItems":1');
    expect(await readFile(path.join(cwd, PAGE), "utf8")).toContain("concepts=1");
    expect(await compileRequests(handle, cwd, ["--max-concepts", "1"], 0)).toBe("[]");
    const cleared = await compileRequests(handle, cwd, [], 0);
    // Clearing the flag restores the untouched default request: its range wording and a schema with no maxItems at all.
    expect(cleared).toContain("identify 3-8 distinct");
    expect(cleared).not.toContain("Return at most");
    expect(cleared).not.toContain("maxItems");
    expect(await readFile(path.join(cwd, PAGE), "utf8")).not.toContain("concepts=1");
  }, CLI_CASE_TIMEOUT_MS);

  it("fails an over-budget extraction before any page is generated", async () => {
    const handle = await aimock.start();
    stubOversizedExtraction(handle);
    const cwd = await aimock.makeWorkspace("# Budget Concept\n\nOne central topic.\n");
    const result = await runCLI(["compile", "--max-concepts", "1"], cwd, mockClaudeEnv(handle));
    expectCLIExit(result, 1);
    expect(result.stdout + result.stderr).toContain("Extraction exceeded the 1-concept budget");
    // Exactly one captured request, the extraction: no page-generation call was made.
    const requests = handle.mock.getRequests();
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0])).toContain("extract_concepts");
    expect(existsSync(path.join(cwd, PAGE))).toBe(false);
    expect(existsSync(path.join(cwd, "wiki/concepts/extra-concept.md"))).toBe(false);
  }, CLI_CASE_TIMEOUT_MS);

  it.each([["0"], ["21"], ["1.5"], ["two"]])("refuses --max-concepts %s before any model request", async (value) => {
    const handle = await aimock.start();
    const cwd = await aimock.makeWorkspace("# Topic\n\nBody.\n");
    const result = await runCLI(["compile", "--max-concepts", value], cwd, mockClaudeEnv(handle));
    expectCLIExit(result, 1);
    expect(result.stderr).toContain("--max-concepts must be an integer from 1 to 20");
    expect(handle.mock.getRequests()).toHaveLength(0);
  }, CLI_CASE_TIMEOUT_MS);

  it("refuses --max-concepts with --report instead of ignoring it", async () => {
    const handle = await aimock.start();
    const cwd = await aimock.makeWorkspace("# Topic\n\nBody.\n");
    const result = await runCLI(["compile", "--report", "run-1", "--max-concepts", "1"], cwd, mockClaudeEnv(handle));
    expectCLIExit(result, 1);
    expect(result.stderr).toContain("it takes no --max-concepts");
  }, CLI_CASE_TIMEOUT_MS);
});
