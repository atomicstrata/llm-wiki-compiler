/**
 * @file `llmwiki compile --section-bytes <n>` through the built CLI: a long
 * source is read in several requests, and values or combinations that could
 * not work are refused before any.
 */
import { describe, expect, it } from "bun:test";
import { mockClaudeEnv, stubCannedCompile, useAimockLifecycle } from "./fixtures/aimock-helper.js";
import { expectCLIExit, runCLI } from "./fixtures/run-cli.js";

const aimock = useAimockLifecycle("section-bytes");
const CLI_CASE_TIMEOUT_MS = 180_000;
const SOURCE = `# Budget Concept\n\n${"One central topic.\n".repeat(400)}`;

/** Compile one source of about 7,600 bytes with `flags`; returns its result and the number of requests it sent. */
async function compileWith(flags: string[]) {
  const handle = await aimock.start();
  stubCannedCompile(handle, "Budget Concept");
  const result = await runCLI(["compile", ...flags], await aimock.makeWorkspace(SOURCE), mockClaudeEnv(handle));
  return { result, text: result.stdout + result.stderr, requests: handle.mock.getRequests().length };
}

describe("compile --section-bytes", () => {
  it("reads a long source one section at a time and writes its page", async () => {
    const { result, text, requests } = await compileWith(["--section-bytes", "4000"]);
    expectCLIExit(result, 0);
    expect(text).toContain("part 2 of 2");
    expect(requests).toBe(3);
  }, CLI_CASE_TIMEOUT_MS);

  it("counts the requests in a dry run and sends nothing", async () => {
    const { result, requests } = await compileWith(["--section-bytes", "4000", "--dry-run"]);
    expectCLIExit(result, 0);
    expect(JSON.parse(result.stdout).sections).toMatchObject({ requests: 2, reuseEligibleRequests: 0, sources: { total: 1 } });
    expect(requests).toBe(0);
  }, CLI_CASE_TIMEOUT_MS);

  it.each([
    [["--section-bytes", "4kb"], "must be a positive whole number"],
    [["--section-bytes", "999"], "at least 1000"],
    [["--section-bytes", "4000", "--report", "run"], "takes no --section-bytes"],
    [["--section-bytes", "4000", "--max-concepts", "5"], "cannot be combined with --max-concepts"],
  ])("refuses %j and sends nothing", async (flags, message) => {
    const { result, text, requests } = await compileWith(flags);
    expectCLIExit(result, 1);
    expect(text).toContain(message);
    expect(requests).toBe(0);
  }, CLI_CASE_TIMEOUT_MS);
});
