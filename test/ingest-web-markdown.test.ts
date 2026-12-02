/**
 * @file test/ingest-web-markdown.test.ts
 * @description HTML → Markdown fidelity rules used by web ingestion.
 *
 * Each case is a minimal SYNTHETIC reproduction of a structure observed in the
 * Wisdom native-ingestion baseline (2026-10-24); no captured page text is used:
 *
 * - MediaWiki wraps section headings in `div.mw-heading` with an "[edit]" link;
 *   Readability's link-density cleanup removed every section heading (S8).
 * - GitHub renders highlighted shell blocks as `<pre>` without `<code>`; their
 *   `# comment` lines became Markdown H1 headings (N3).
 * - Tables were flattened to one cell per line (S13, N2, N4).
 * - Heading permalink icons produced `[](#anchor)` noise (S13); code lost its
 *   fences and language.
 */

import { describe, it, expect } from "bun:test";
import { JSDOM } from "jsdom";
import { htmlToReadableMarkdown, prepareDocumentForReadability } from "../src/ingest/web-markdown.js";

const BASE = "https://example.org/docs/page";

/** Enough paragraphs for Readability to treat the container as the article. */
const PROSE = Array.from({ length: 4 }, (_, i) =>
  `<p>Paragraph ${i} explains the topic in enough words, with commas, to read like real article prose.</p>`).join("");

/** Convert an article body (inside a page shell) and return its Markdown. */
async function convert(articleHtml: string): Promise<string> {
  const html = `<!doctype html><html><head><title>Fixture</title></head><body><article>${PROSE}${articleHtml}${PROSE}</article></body></html>`;
  return (await htmlToReadableMarkdown(html, BASE)).markdown;
}

describe("heading hierarchy", () => {
  it("keeps headings wrapped together with an edit link", async () => {
    const markdown = await convert(
      `<div class="mw-heading mw-heading2"><h2 id="Definition">Definition</h2><span class="mw-editsection">` +
      `<span>[</span><a href="/w/index.php?title=X&action=edit&section=1">edit</a><span>]</span></span></div>${PROSE}` +
      `<div class="mw-heading mw-heading3"><h3 id="Model-Based">Model-Based</h3><span class="mw-editsection">` +
      `<a href="/w/index.php?title=X&action=edit&section=2">edit</a></span></div>`,
    );
    expect(markdown).toMatch(/^## Definition$/m);
    expect(markdown).toMatch(/^### Model-Based$/m);
    expect(markdown).not.toContain("action=edit");
  });

  it("does not unwrap a heading whose wrapper carries real content", async () => {
    const markdown = await convert(`<div><h2>Results</h2><p>The measured improvement held across every benchmark we ran.</p></div>`);
    expect(markdown).toMatch(/^## Results$/m);
    expect(markdown).toContain("The measured improvement held across every benchmark we ran.");
  });

  it("unwraps only heading wrappers whose other children are recognized controls", () => {
    // [wrapper sibling HTML, expected unwrap]: content of every kind must survive the transform.
    const cases: Array<[string, boolean]> = [
      ["Direct text", false],
      ["<p>Short paragraph.</p>", false],
      [`<p><a href="/dataset">Dataset</a></p>`, false],
      [`<img src="/figure.png" alt="Results">`, false],
      [`<span class="mw-editsection"><span>[</span><a href="/w/index.php?action=edit">edit</a><span>]</span></span>`, true],
      [`<a href="#section" class="anchor"><svg></svg></a>`, true],
    ];
    for (const [sibling, expectUnwrapped] of cases) {
      const { document } = new JSDOM(`<body><div id="w"><h2>Heading</h2>${sibling}</div></body>`).window;
      const before = document.body.textContent;
      prepareDocumentForReadability(document);
      expect(document.getElementById("w") === null, sibling).toBe(expectUnwrapped);
      expect(document.querySelector("h2")?.textContent).toBe("Heading");
      if (!expectUnwrapped) expect(document.body.innerHTML, sibling).toContain(sibling.replace(/>$/, ""));
      if (!expectUnwrapped) expect(document.body.textContent).toBe(before);
    }
  });

});

describe("heading hierarchy (content beside headings)", () => {
  it("keeps a citation link or image beside a descriptive heading through the whole pipeline", async () => {
    // Reviewer witness (Codex, review-sibling-baseline): the baseline kept both; an earlier
    // revision of the heading rule dropped them.
    const markdown = await convert(
      `<div><h2>Evidence supporting this mechanistic conclusion</h2><p><a href="/dataset">Dataset</a></p></div>${PROSE}` +
      `<div><h2>Figure supporting this mechanistic conclusion</h2><img src="/figure.png" alt="Results"></div>`,
    );
    expect(markdown).toContain("[Dataset](https://example.org/dataset)");
    expect(markdown).toContain("![Results](https://example.org/figure.png)");
  });

  it("keeps direct text and short paragraphs that share a wrapper with a heading", async () => {
    const markdown = await convert(
      `<div><h2>Direct</h2>Valuable direct text beside the heading.</div>${PROSE}` +
      `<div><h3>Short</h3><p>Yes.</p><span>Note</span></div>`,
    );
    expect(markdown).toContain("Valuable direct text beside the heading.");
    expect(markdown).toMatch(/^### Short$/m);
    expect(markdown).toMatch(/^Yes\.$/m);
    expect(markdown).toContain("Note");
  });

  it("drops empty permalink anchors but keeps linked images", async () => {
    const markdown = await convert(
      `<h2><a href="#usage" class="anchor"><span class="icon"></span></a><span>Usage</span></h2>` +
      `<p><a href="https://example.org/badge"><img src="https://example.org/b.svg" alt="badge"></a></p>`,
    );
    expect(markdown).toMatch(/^## Usage$/m);
    expect(markdown).not.toContain("[](#usage)");
    expect(markdown).toContain("[![badge](https://example.org/b.svg)](https://example.org/badge)");
  });
});

describe("code blocks", () => {
  it("fences a <pre> without <code> and keeps shell comments as code", async () => {
    const markdown = await convert(
      `<div class="highlight highlight-source-shell"><pre><span class="pl-c"># Watch a package</span>\npnpm build --watch</pre></div>`,
    );
    expect(markdown).toContain("```shell\n# Watch a package\npnpm build --watch\n```");
    // The comment line occurs once: inside the fence, not as an extra heading.
    expect(markdown.match(/^# Watch a package$/gm)).toHaveLength(1);
  });

  it("keeps the language of pre > code blocks", async () => {
    const markdown = await convert(`<pre><code class="language-python">import x\nprint(x)\n</code></pre>`);
    expect(markdown).toContain("```python\nimport x\nprint(x)\n```");
  });

  it("chooses a fence longer than any backtick run in the code", async () => {
    const markdown = await convert("<pre><code>Use ``` to fence code</code></pre>");
    expect(markdown).toContain("````\nUse ``` to fence code\n````");
  });

  it("replaces a KaTeX formula by its own TeX annotation: display as a math fence, inline as $code$", async () => {
    const katex = (tex: string, visual: string) => `<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">${visual}</span></span>`;
    const markdown = await convert(`<p>The prior ${katex("P(\\theta)", "P(θ)")} is updated.</p><span class="katex-display">${katex("P(D) = \\int P(D|\\theta) d\\theta", "P(D)=∫P(D∣θ)dθ")}</span>`);
    expect(markdown).toContain("The prior `$P(\\theta)$` is updated.");
    expect(markdown).toContain("```math\nP(D) = \\int P(D|\\theta) d\\theta\n```");
    expect(markdown).not.toContain("P(D)=∫P(D∣θ)dθ");
  });

  it("keeps the lines of a Prism-rendered block whose lines end in <br> (Docusaurus token-line)", async () => {
    const line = (text: string) => `<span class="token-line"><span class="token plain">${text}</span><br></span>`;
    const markdown = await convert(`<pre class="prism-code language-python"><code>${line("from litellm import completion")}${line("import os")}${line("")}${line('response = completion(model="x")')}</code></pre>`);
    expect(markdown).toContain('```python\nfrom litellm import completion\nimport os\n\nresponse = completion(model="x")\n```');
  });
});

describe("tables", () => {
  it("renders a pipe table with a header row and escaped pipes", async () => {
    const markdown = await convert(
      `<table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody>` +
      `<tr><td>MTEB</td><td>61.2</td></tr><tr><td>a|b</td><td><a href="/x">link</a></td></tr></tbody></table>`,
    );
    expect(markdown).toContain("| Metric | Value |\n| --- | --- |\n| MTEB | 61.2 |");
    expect(markdown).toContain("| a\\|b | [link](https://example.org/x) |");
  });

  it("pads ragged rows to the widest row", async () => {
    const markdown = await convert(`<table><tr><td>Only</td></tr><tr><td>A</td><td>B</td></tr></table>`);
    expect(markdown).toContain("| Only |  |\n| --- | --- |\n| A | B |");
  });

  it("keeps a column-spanning value in its first column", async () => {
    const markdown = await convert(`<table><tr><th>A</th><th>B</th><th>C</th></tr><tr><td colspan="2">wide</td><td>c</td></tr></table>`);
    expect(markdown).toContain("| A | B | C |\n| --- | --- | --- |\n| wide |  | c |");
  });

});

describe("tables (spans and nesting)", () => {
  it("bounds an overlarge colspan instead of allocating a huge row", async () => {
    const markdown = await convert(`<table><tr><th>A</th><th>B</th></tr><tr><td colspan="999999999">wide</td></tr></table>`);
    const separator = markdown.split("\n").find((line) => line.startsWith("| ---"));
    expect(separator?.split("---").length).toBe(1001);
    expect(markdown).toContain("| wide |");
  });

  it("keeps row-spanning tables as HTML instead of misaligning values", async () => {
    const markdown = await convert(
      `<table><tr><th>Group</th><th>Item</th></tr><tr><td rowspan="2">G1</td><td>a</td></tr><tr><td>b</td></tr></table>`,
    );
    expect(markdown).toContain(`<td rowspan="2">G1</td>`);
    expect(markdown).not.toContain("| --- |");
  });

  it("keeps a table containing a nested table as HTML without leaking inner rows", async () => {
    const markdown = await convert(
      `<table><tr><th>Outer</th><th>Detail</th></tr><tr><td>row</td><td>` +
      `<table><tr><th>k</th><th>v</th></tr><tr><td>inner value</td><td>2</td></tr></table></td></tr></table>`,
    );
    expect(markdown).toContain("<td>inner value</td>");
    expect(markdown).not.toMatch(/\| inner value \|/);
  });
});
