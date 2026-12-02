/**
 * @file test/ingest-web-site-rules.test.ts
 * @description Recognized-page rules that keep content Readability drops.
 *
 * SYNTHETIC reproductions of structures seen in the Wisdom native-ingestion
 * baseline (2026-10-24); repository names and text are invented:
 *
 * - A Hugging Face repository tree page (N5) lists files as server-rendered
 *   `<li>` rows; Readability returned an unrelated usage widget instead. The
 *   listing rule applies only on huggingface.co tree paths, to rows naming the
 *   page's own repository revision.
 * - A Stanford Encyclopedia of Philosophy entry (S12) keeps its bibliography
 *   beside the main text; Readability dropped it. Recognized reference sections
 *   are appended once, with absolute links, and only on recognized pages.
 */

import { describe, it, expect } from "bun:test";
import MarkdownIt from "markdown-it";
import { htmlToReadableMarkdown } from "../src/ingest/web-markdown.js";

const PROSE = Array.from({ length: 5 }, (_, i) =>
  `<p>Paragraph ${i} explains the topic in enough words, with commas, to read like real article prose.</p>`).join("");

/** One tree row shaped like the observed listing (name link, size link, commit link, time). */
function treeRow(repo: string, kind: "blob" | "tree", name: string, size: string): string {
  return `<li><div><a href="/${repo}/${kind}/main/${name}"><span>${name}</span></a></div>` +
    `<a href="/${repo}/resolve/main/${name}?download=true"><span>${size}</span></a>` +
    `<a href="/${repo}/commit/abc123"><span>Add ${name}</span></a>` +
    `<a href="/${repo}/commit/abc123"><time datetime="2025-09-03T20:10:46">about 1 year ago</time></a></li>`;
}

/** A tree page: a usage widget Readability prefers, then the file list. */
function treePage(repo: string): string {
  const widget = `<div><h3>Instructions to use ${repo}</h3><p>Install the library and load the model.</p></div>`;
  const rows = [treeRow(repo, "tree", "onnx", ""), treeRow(repo, "blob", "config.json", "1.77 kB"), treeRow(repo, "blob", "tokenizer.json", "33.4 MB")];
  // A row naming another repository, inside the same list, must not be listed.
  const foreign = `<li><a href="/other/repo/blob/main/secret.json">secret.json</a></li>`;
  return `<!doctype html><html><head><title>${repo} at main</title></head><body>${widget}<ul>${rows.join("")}${foreign}</ul></body></html>`;
}

describe("Hugging Face repository tree listing", () => {
  it("renders the page's file inventory as a labelled table", async () => {
    const { title, markdown } = await htmlToReadableMarkdown(treePage("acme/demo-model"), "https://huggingface.co/acme/demo-model/tree/main");
    expect(title).toBe("acme/demo-model at main");
    expect(markdown).toContain("## Files in acme/demo-model at main");
    expect(markdown).toContain("file contents were not retrieved");
    expect(markdown).toContain("| [onnx](https://huggingface.co/acme/demo-model/tree/main/onnx) | folder |  | Add onnx | 2025-09-03T20:10:46 |");
    expect(markdown).toContain("| [config.json](https://huggingface.co/acme/demo-model/blob/main/config.json) | file | 1.77 kB | Add config.json |");
    expect(markdown).not.toContain("secret.json");
    expect(markdown).not.toContain("download=true");
  });

  it("ignores a link on another origin even when its path looks like this repository's", async () => {
    const page = treePage("acme/demo-model").replace(
      "</ul>",
      `<li><a href="https://evil.example/acme/demo-model/blob/main/lookalike.json">lookalike.json</a></li></ul>`,
    );
    const { markdown } = await htmlToReadableMarkdown(page, "https://huggingface.co/acme/demo-model/tree/main");
    expect(markdown).toContain("config.json");
    expect(markdown).not.toContain("lookalike.json");
    expect(markdown).not.toContain("evil.example");
  });

});

describe("Hugging Face repository tree listing (escaping and scope)", () => {
  it("keeps file names with brackets, parentheses and pipes intact for a Markdown consumer", async () => {
    const name = "data[1](final)|v2.json";
    const page = treePage("acme/demo-model").replace("</ul>", `${treeRow("acme/demo-model", "blob", name, "2 kB")}</ul>`);
    const { markdown } = await htmlToReadableMarkdown(page, "https://huggingface.co/acme/demo-model/tree/main");
    const tokens = new MarkdownIt().parse(markdown, {});
    const links = tokens.flatMap((token) => token.children ?? []).filter((token) => token.type === "link_open");
    const link = links.find((token) => decodeURIComponent(token.attrGet("href") ?? "").endsWith(name));
    expect(link, markdown).toBeDefined();
    const inline = tokens.find((token) => token.children?.includes(link!));
    const text = inline!.children!.slice(inline!.children!.indexOf(link!) + 1).find((token) => token.type === "text");
    expect(text?.content).toBe(name);
    expect(decodeURIComponent(link!.attrGet("href")!)).toBe(`https://huggingface.co/acme/demo-model/blob/main/${name}`);
  });

  it("does not apply the listing rule on another host with the same markup", async () => {
    const { markdown } = await htmlToReadableMarkdown(treePage("acme/demo-model"), "https://example.org/acme/demo-model/tree/main");
    expect(markdown).not.toContain("## Files in");
  });

  it("does not apply the listing rule to a model card (non-tree) page, even one listing files", async () => {
    const files = `<ul>${treeRow("acme/demo-model", "blob", "config.json", "1 kB")}</ul>`;
    const card = `<!doctype html><html><head><title>Card</title></head><body><article><h1>Model card</h1>${PROSE}${files}</article></body></html>`;
    const { markdown } = await htmlToReadableMarkdown(card, "https://huggingface.co/acme/demo-model");
    expect(markdown).not.toContain("## Files in");
    expect(markdown).toContain("Paragraph 4 explains the topic");
  });
});

/** An SEP-shaped entry: main text plus sibling reference sections under #aueditable. */
function encyclopediaEntry(): string {
  return `<!doctype html><html><head><title>Entry</title></head><body><div id="article"><div id="aueditable">` +
    `<div id="main-text"><h1>Entry</h1>${PROSE}${PROSE}</div>` +
    `<div id="bibliography"><h2>Bibliography</h2><ul><li>Author, A., 1999, <a href="../other-entry/">A Study of Things</a>.</li>` +
    `<li>Writer, B., 2004, Another Study.</li></ul></div>` +
    `<div id="academic-tools"><h2>Academic Tools</h2><ul><li><a href="https://tools.example/cite">How to cite</a></li></ul></div>` +
    `</div></div></body></html>`;
}

describe("reference sections dropped by Readability", () => {
  it("appends a recognized encyclopedia bibliography with absolute links, once", async () => {
    const { markdown } = await htmlToReadableMarkdown(encyclopediaEntry(), "https://plato.stanford.edu/entries/entry/");
    expect(markdown.match(/^## Bibliography$/gm)).toHaveLength(1);
    expect(markdown).toContain("[A Study of Things](https://plato.stanford.edu/entries/other-entry/)");
    expect(markdown).toContain("Writer, B., 2004, Another Study.");
    expect(markdown).not.toContain("How to cite");
  });

  it("does not duplicate a bibliography that Readability already kept", async () => {
    const entry = `<!doctype html><html><head><title>Entry</title></head><body><div id="aueditable"><h1>Entry</h1>${PROSE}${PROSE}` +
      `<div id="bibliography"><h2>Bibliography</h2><p>${"Author, A., 1999, A Study of Things, with a long annotated description. ".repeat(4)}</p></div>` +
      `</div></body></html>`;
    const { markdown } = await htmlToReadableMarkdown(entry, "https://plato.stanford.edu/entries/entry/");
    expect(markdown.match(/^## Bibliography$/gm)).toHaveLength(1);
  });

  it("does not append encyclopedia sections on an unrecognized host", async () => {
    const { markdown } = await htmlToReadableMarkdown(encyclopediaEntry(), "https://example.org/entries/entry/");
    expect(markdown).not.toContain("Another Study");
  });

  it("keeps a DPUB doc-bibliography section on any host without duplicating it", async () => {
    const page = `<!doctype html><html><head><title>Paper</title></head><body><div><article><h1>Paper</h1>${PROSE}${PROSE}</article>` +
      `<section role="doc-bibliography"><h2>References</h2><ol><li>Citation one, 2020.</li></ol></section></div></body></html>`;
    const { markdown } = await htmlToReadableMarkdown(page, "https://example.org/paper");
    expect(markdown.match(/Citation one, 2020\./g)).toHaveLength(1);
  });
});
