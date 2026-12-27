/**
 * @file test/query-page-limit-cli.test.ts
 * @description Built-CLI witness for `query --pages`: it beats
 * `LLMWIKI_QUERY_PAGE_LIMIT`, the dropped-pages warning is printed, and an
 * unusable value is refused before credentials or any provider request.
 */

import { expect, it } from "bun:test";
import path from "node:path";
import { useAimockLifecycle, mockClaudeEnv } from "./fixtures/aimock-helper.js";
import { expectCLIExit, runCLI } from "./fixtures/run-cli.js";
import { stageCitationWorkspace } from "./fixtures/query-answer-citations.js";
import { writePage } from "./fixtures/write-page.js";

const aimock = useAimockLifecycle("query-page-limit-cli");

/** A wiki with three pickable concepts and a selector that picks all of them. */
async function setup() {
  const root = await aimock.makeWorkspace("# Source\n");
  await stageCitationWorkspace(root);
  const slugs = ["one", "two", "three"];
  for (const slug of slugs) {
    await writePage(path.join(root, "wiki/concepts"), slug, { title: slug, summary: "s" }, `${slug} body.`);
  }
  const handle = await aimock.start();
  const pages = slugs.map((slug) => `concepts/${slug}`);
  handle.mock.onToolCall("select_pages", {
    toolCalls: [{ name: "select_pages", arguments: { pages, reasoning: "All" } }],
  });
  handle.mock.onMessage(/.*/, { content: "An answer." });
  const env = { ...mockClaudeEnv(handle), VOYAGE_API_KEY: "", LLMWIKI_EMBEDDINGS: "off",
    ANTHROPIC_AUTH_TOKEN: "", LLMWIKI_CLAUDE_SETTINGS_PATH: path.join(root, "no-settings.json") };
  return { root, handle, env };
}

it("lets --pages beat the setting and prints the dropped-pages warning", async () => {
  const { root, env } = await setup();
  const result = await runCLI(["query", "q", "--pages", "2"], root, { ...env, LLMWIKI_QUERY_PAGE_LIMIT: "1" });
  expectCLIExit(result, 0);
  expect(result.stdout).toContain("Selected 2 page(s)");
  expect(result.stdout).toContain("The model selected 3 pages; reading the first 2.");
}, 30_000);

it.each(["0", "1.5", "abc", "51", ""])("refuses --pages %p before any provider request", async (pages) => {
  const { root, handle, env } = await setup();
  const result = await runCLI(["query", "q", "--pages", pages], root, { ...env, ANTHROPIC_API_KEY: "" });
  expectCLIExit(result, 1);
  expect(result.stderr).toContain("--pages must be an integer from 1 to 50");
  expect(handle.mock.getRequests()).toHaveLength(0);
}, 30_000);
