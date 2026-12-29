/**
 * Qualified citations must survive real query generation, publication and
 * viewer rendering without changing streamed bytes or namespace identity.
 * External model calls alone are stubbed; disk reads and citation gates run.
 */
import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { mocked } from "./mocked.js";
import { restoreEnv, stubEnv } from "./stubs.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createWiki } from "../src/index.js";
import { generateAnswer } from "../src/commands/query.js";
import { callClaude } from "../src/utils/llm.js";
import { readCandidate } from "../src/compiler/candidates.js";
import { buildViewerSnapshot } from "../src/viewer/snapshot.js";
import { renderPageHtml } from "../src/viewer/render.js";
import { checkBrokenWikilinks } from "../src/linter/rules.js";
import { planLintFixes } from "../src/linter/fix-plan.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { stageCitationWorkspace } from "./fixtures/query-answer-citations.js";

vi.mock("../src/utils/llm.js", () => ({ callClaude: vi.fn() }));
const root = useTempRoot();
beforeEach(async () => {
  stubEnv("LLMWIKI_PROVIDER", "anthropic");
  stubEnv("ANTHROPIC_API_KEY", "offline-test-key");
  stubEnv("LLMWIKI_EMBEDDINGS", "off");
  await stageCitationWorkspace(root.dir);
});
afterEach(() => restoreEnv());

/** Select alpha and stream precisely the supplied answer, in separate chunks. */
function answerWith(answer: string): void {
  mocked(callClaude).mockReset()
    .mockResolvedValueOnce(JSON.stringify({ pages: ["concepts/alpha"], reasoning: "Selected alpha" }))
    .mockImplementationOnce(async ({ onToken }) => {
      onToken?.(answer.slice(0, 10));
      onToken?.(answer.slice(10));
      return answer;
    });
}

it.each([false, true])("keeps qualified citations usable through saved query review=%s", async (review) => {
  const answer = "Grounded answer. [[concepts/alpha|Alpha]]";
  answerWith(answer);
  const streamed: string[] = [];
  const result = await generateAnswer(root.dir, "Explain alpha", {
    save: true, review, onToken: (token) => streamed.push(token),
  });
  expect(result.answerCitations?.citations).toEqual([
    { target: "concepts/alpha", status: "resolved", pageId: "concepts/alpha" },
  ]);
  expect(result.publicationRefusal).toBeUndefined();
  expect(result.answer).toBe(answer);
  expect(streamed.join("")).toBe(answer);
  if (review) {
    const candidate = await readCandidate(root.dir, result.candidateId!);
    expect(candidate?.body).toContain(answer);
    expect(candidate?.citationManifest?.citations).toEqual(result.answerCitations?.citations);
  } else {
    expect(await readFile(path.join(root.dir, `wiki/queries/${result.saved}.md`), "utf8")).toContain(answer);
    const snapshot = await buildViewerSnapshot(root.dir);
    expect(renderPageHtml(answer, snapshot, { isLoopback: true }).html).toContain('data-page-id="concepts/alpha"');
    expect(await checkBrokenWikilinks(root.dir)).toEqual([]);
  }
  expect(callClaude).toHaveBeenCalledTimes(2);
});

it.each(["alpha", "Raw Name"])("resolves the exact query stem %s without redirecting to a concept", async (stem) => {
  await writeFile(path.join(root.dir, `wiki/queries/${stem}.md`), "---\ntitle: Alpha Query\n---\nQuery facts.\n");
  answerWith(`Query facts. [[queries/${stem}]]`);
  const result = await createWiki({ root: root.dir }).query("Explain alpha");
  expect(result.answerCitations?.citations).toEqual([
    { target: `queries/${stem}`, status: "resolved", pageId: `queries/${stem}` },
  ]);
});

it("refuses publication of a missing qualified query even when a same-slug concept exists", async () => {
  answerWith("Wrong namespace. [[queries/alpha]]");
  const result = await createWiki({ root: root.dir }).query("Explain alpha", { save: true });
  expect(result.publicationRefusal).toMatchObject({ code: "broken", targets: ["queries/alpha"] });
  expect(result.saved).toBeUndefined();
});

it.each(["wiki/research/concepts", "wiki/research/wiki/concepts"])(
  "wiki-wide lint never treats nested directory %s as a default target", async (directory) => {
    await mkdir(path.join(root.dir, directory), { recursive: true });
    await writeFile(path.join(root.dir, directory, "ghost.md"), "A nested page, not a default concept.\n");
    await writeFile(path.join(root.dir, "wiki/queries/answer.md"), "See [[concepts/ghost]] and [[concepts/alpha]].\n");
    const broken = await checkBrokenWikilinks(root.dir, "wiki-wide");
    expect(broken).toHaveLength(1);
    expect(broken[0].message).toContain("concepts/ghost");
    const plans = await planLintFixes(root.dir);
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ kind: "recommendation" });
  },
);
