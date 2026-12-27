/**
 * @file `llmwiki compile --max-prompt-bytes <n>` through the built CLI: the
 * limit reaches the compile, a refusal names the source before any request,
 * and values or combinations that could not work are refused.
 */
import { describe, expect, it } from "bun:test";
import { mockClaudeEnv, stubCannedCompile, useAimockLifecycle } from "./fixtures/aimock-helper.js";
import { expectCLIExit, runCLI } from "./fixtures/run-cli.js";

const aimock = useAimockLifecycle("max-prompt-bytes");
const CLI_CASE_TIMEOUT_MS = 180_000;
const SOURCE = `# Budget Concept\n\n${"One central topic.\n".repeat(400)}`;

/** Run a compile of one long source with `flags`; returns its exit code, text and the number of requests it sent. */
async function compileWith(flags: string[]): Promise<{ exit: (code: number) => void; text: string; requests: number }> {
  const handle = await aimock.start();
  stubCannedCompile(handle, "Budget Concept");
  const result = await runCLI(["compile", ...flags], await aimock.makeWorkspace(SOURCE), mockClaudeEnv(handle));
  return { exit: (code) => expectCLIExit(result, code), text: result.stdout + result.stderr, requests: handle.mock.getRequests().length };
}

describe("compile --max-prompt-bytes", () => {
  it("writes a page from part of its source and says so", async () => {
    const { exit, text, requests } = await compileWith(["--max-prompt-bytes", "11500"]);
    exit(0);
    expect(text).toContain("Written from only part of their sources: budget-concept");
    expect(requests).toBe(2);
  }, CLI_CASE_TIMEOUT_MS);

  it("names a source that cannot be read whole, and sends nothing", async () => {
    const { exit, text, requests } = await compileWith(["--max-prompt-bytes", "8000"]);
    exit(1);
    expect(text).toMatch(/maxPromptBytes is 8000, too small for: source \S+\.md \(needs \d+\)/);
    expect(requests).toBe(0);
  }, CLI_CASE_TIMEOUT_MS);

  it.each([
    [["--max-prompt-bytes", "0"], "must be a positive whole number"],
    [["--max-prompt-bytes", "10kb"], "must be a positive whole number"],
    [["--max-prompt-bytes", "8000", "--dry-run"], "applies to a real compile"],
  ])("refuses %j", async (flags, message) => {
    const { exit, text } = await compileWith(flags);
    exit(1);
    expect(text).toContain(message);
  }, CLI_CASE_TIMEOUT_MS);
});
