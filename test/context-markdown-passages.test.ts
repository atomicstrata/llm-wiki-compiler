/**
 * @file The Markdown output of `llmwiki context` holds the passages semantic
 * search found, the same ones as `--json`: an agent that is given the text must
 * not have to answer from page names and line numbers. Driven through the built
 * CLI under the offline provider, so no credential and no network is needed.
 */
import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mergeFreshAttempts, writePendingEmbeddings } from "../src/utils/pending-embeddings.js";
import { expectCLIExit, runCLI } from "./fixtures/run-cli.js";
import { writePage } from "./fixtures/write-page.js";

const OFFLINE = { LLMWIKI_PROVIDER: "offline" };
const PROMPT = "how does sparse attention handle long contexts";
const BODY = "Sparse attention handles long contexts.\n\n## Primary Pages\n\nEach token attends to a subset of tokens. ^[paper.md:3-4]";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "context-passages-"));
  for (const dir of ["sources", "wiki/concepts", ".llmwiki"]) await mkdir(path.join(root, dir), { recursive: true });
  await writePage(path.join(root, "wiki/concepts"), "sparse-attention", { title: "Sparse attention", summary: "A summary." }, BODY);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Embed the page, as a compile does. */
async function embedPage(): Promise<void> {
  await writePendingEmbeddings(root, mergeFreshAttempts([], ["concepts/sparse-attention"]));
  expectCLIExit(await runCLI(["compile"], root, OFFLINE), 0);
}

/** The output of `llmwiki context` for {@link PROMPT}. */
async function contextOutput(...flags: string[]): Promise<string> {
  const result = await runCLI(["context", PROMPT, ...flags], root, OFFLINE);
  expectCLIExit(result, 0);
  return result.stdout;
}

it("quotes every passage the JSON output has, before the page's sources", async () => {
  await embedPage();
  const pack = JSON.parse(await contextOutput("--json")) as { primary: { chunks: { text: string }[] }[] };
  const passages = pack.primary.flatMap(({ chunks }) => chunks.map(({ text }) => text));
  expect(passages.join("\n")).toContain("Each token attends to a subset of tokens.");
  const markdown = await contextOutput();
  for (const passage of passages) expect(markdown).toContain(passage.split("\n").map((line) => `> ${line}`).join("\n"));
  expect(markdown.indexOf("> Sparse attention handles long contexts.")).toBeLessThan(markdown.indexOf("Sources: `paper.md:3-4`"));
  // A heading inside a passage stays inside its quote.
  expect(markdown.match(/^## Primary Pages$/gm)).toHaveLength(1);
});

it("prints no passage heading when none was found", async () => {
  expect(await contextOutput()).not.toContain("Passage");
});
