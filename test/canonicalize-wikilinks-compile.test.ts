/**
 * @file test/canonicalize-wikilinks-compile.test.ts
 * @description The real `llmwiki compile` path writes Obsidian-resolvable
 * links: a link the model wrote by title is renamed to the page's filename
 * with the same visible text, against this compile's concepts and the existing
 * pages it was offered. Unresolvable links, literal slugs and code stay as
 * written, and a page already on disk is not rewritten. Synthetic content only.
 */

import { describe, it, expect } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { mockClaudeEnv, useAimockLifecycle, type MockClaudeHandle } from "./fixtures/aimock-helper.js";
import { runCLI, expectCLIExit } from "./fixtures/run-cli.js";

const aimock = useAimockLifecycle("canonicalize-wikilinks");
const LINKING_BODY = "Links: [[Beta Topic]], [[Gamma Topic|the gamma]], [[beta-topic]], [[Nowhere Topic]], `[[Beta Topic]]`.";
const EXISTING_PAGE = "---\ntitle: Gamma Topic\nsummary: s\nsources: []\n---\n\nSee [[Alpha Topic]] here.\n";

/** Two concepts, each page body linking by title, by slug, to a missing page and inside code. */
function stubLinkingPages(handle: MockClaudeHandle, body = LINKING_BODY): void {
  const concepts = ["Alpha Topic", "Beta Topic"].map((concept) => (
    { concept, summary: `About ${concept}.`, is_new: true, tags: [], confidence: 0.9 }));
  handle.mock.onToolCall("extract_concepts", { toolCalls: [{ name: "extract_concepts", arguments: { concepts } }] });
  handle.mock.onMessage(/.*/, { content: body });
}

describe("compile canonicalizes generated wikilinks (real CLI)", () => {
  it("renames title links to filenames without touching literal slugs, code or existing pages", async () => {
    const handle = await aimock.start();
    stubLinkingPages(handle);
    const cwd = await aimock.makeWorkspace("# Notes\n\nAlpha and beta.\n", "notes.md");
    await mkdir(path.join(cwd, "wiki/concepts"), { recursive: true });
    await writeFile(path.join(cwd, "wiki/concepts/gamma-topic.md"), EXISTING_PAGE);
    expectCLIExit(await runCLI(["compile"], cwd, mockClaudeEnv(handle)), 0);
    const alpha = await readFile(path.join(cwd, "wiki/concepts/alpha-topic.md"), "utf8");
    expect(alpha).toContain(
      "Links: [[beta-topic|Beta Topic]], [[gamma-topic|the gamma]], [[beta-topic]], [[Nowhere Topic]], `[[Beta Topic]]`.",
    );
    const beta = await readFile(path.join(cwd, "wiki/concepts/beta-topic.md"), "utf8");
    expect(beta).toContain("[[beta-topic|Beta Topic]]");
    expect(await readFile(path.join(cwd, "wiki/concepts/gamma-topic.md"), "utf8")).toContain("[[Alpha Topic]]");
  }, 60_000);

  it("writes the same links into pending review candidates", async () => {
    const handle = await aimock.start();
    stubLinkingPages(handle);
    const cwd = await aimock.makeWorkspace("# Notes\n\nAlpha and beta.\n", "notes.md");
    expectCLIExit(await runCLI(["compile", "--review"], cwd, mockClaudeEnv(handle)), 0);
    const dir = path.join(cwd, ".llmwiki/candidates");
    const files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
    const bodies = await Promise.all(files.map((name) => readFile(path.join(dir, name), "utf8")));
    expect(bodies.length).toBe(2);
    for (const body of bodies) {
      expect(body).toContain("[[beta-topic|Beta Topic]], [[Gamma Topic|the gamma]], [[beta-topic]], [[Nowhere Topic]]");
    }
  }, 60_000);

  it("does not let a listed title shadow an unlisted page that owns the slug", async () => {
    const handle = await aimock.start();
    stubLinkingPages(handle, "See [[Foo]] and [[Odd Title]].");
    const cwd = await aimock.makeWorkspace("# Notes\n\nAlpha and beta.\n", "notes.md");
    await mkdir(path.join(cwd, "wiki/concepts"), { recursive: true });
    await mkdir(path.join(cwd, "wiki/queries"), { recursive: true });
    await writeFile(path.join(cwd, "wiki/concepts/odd-slug.md"), "---\ntitle: Foo\nsummary: s\nsources: []\n---\n\nBody.\n");
    await writeFile(path.join(cwd, "wiki/queries/foo.md"), "---\ntitle: Foo query\nsummary: s\nsources: []\n---\n\nAnswer.\n");
    expectCLIExit(await runCLI(["compile"], cwd, mockClaudeEnv(handle)), 0);
    const alpha = await readFile(path.join(cwd, "wiki/concepts/alpha-topic.md"), "utf8");
    expect(alpha).toContain("See [[Foo]] and [[Odd Title]].");
    expect(alpha).not.toContain("odd-slug");
  }, 60_000);

  it("leaves a .md target alone so it keeps the slug the viewer reads", async () => {
    const handle = await aimock.start();
    stubLinkingPages(handle, "See [[Foo.md]].");
    const cwd = await aimock.makeWorkspace("# Notes\n\nAlpha and beta.\n", "notes.md");
    await mkdir(path.join(cwd, "wiki/concepts"), { recursive: true });
    for (const slug of ["foo", "foo-md"]) {
      await writeFile(path.join(cwd, `wiki/concepts/${slug}.md`), `---\ntitle: ${slug}\nsummary: s\nsources: []\n---\n\nBody.\n`);
    }
    expectCLIExit(await runCLI(["compile"], cwd, mockClaudeEnv(handle)), 0);
    const alpha = await readFile(path.join(cwd, "wiki/concepts/alpha-topic.md"), "utf8");
    expect(alpha).toContain("See [[Foo.md]].");
  }, 60_000);
  it("leaves a body unchanged when a rewrite would turn a line into a table header", async () => {
    const handle = await aimock.start();
    const body = "Deployed with [[Beta Topic]]\n---|---\n";
    stubLinkingPages(handle, body);
    const cwd = await aimock.makeWorkspace("# Notes\n\nAlpha and beta.\n", "notes.md");
    expectCLIExit(await runCLI(["compile"], cwd, mockClaudeEnv(handle)), 0);
    const alpha = await readFile(path.join(cwd, "wiki/concepts/alpha-topic.md"), "utf8");
    expect(alpha).toContain(body);
    expect(alpha).not.toContain("[[beta-topic|");
  }, 60_000);
});
