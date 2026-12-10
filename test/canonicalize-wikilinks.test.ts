/**
 * @file test/canonicalize-wikilinks.test.ts
 * @description The public `canonicalizeWikilinks` helper: links are renamed to
 * the page's Markdown filename (what Obsidian resolves) with the visible text
 * unchanged, and anything it cannot verify is left exactly as written. The
 * synthetic inventories below are not taken from any real wiki.
 */

import { describe, it, expect, spyOn } from "bun:test";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type MarkdownIt from "markdown-it";
import { canonicalizeWikilinks, CANONICALIZE_WIKILINKS_ALGORITHM_VERSION, type WikilinkPage } from "../src/index.js";
import { pagesFromLinkTargets } from "../src/compiler/link-targets.js";
import { canonicalizeWikilinksByFilename } from "../src/wiki/canonicalize-wikilinks.js";
import { findWikilinks } from "../src/wiki/wikilinks.js";

// The production parsers load markdown-it through require, so spy on that copy.
const MarkdownItClass = createRequire(import.meta.url)("markdown-it") as typeof MarkdownIt;

const PAGES: WikilinkPage[] = [
  { path: "wiki/concepts/argo-cd-ownership.md", title: "Argo CD Ownership Model", aliases: ["Argo CD"] },
  { path: "wiki/concepts/plain-page.md", title: "Plain Page" },
  { path: "wiki/concepts/Legacy Name.md" },
];

/** Canonicalize `markdown` against {@link PAGES} unless another inventory is given. */
function run(markdown: string, pages: readonly WikilinkPage[] = PAGES) {
  return canonicalizeWikilinks(markdown, pages);
}

describe("canonicalizeWikilinks rewriting", () => {
  it("names the file and keeps a bare link's visible text", () => {
    expect(run("See [[Plain Page]].").markdown).toBe("See [[plain-page|Plain Page]].");
  });

  it("keeps an explicit label verbatim, spacing included", () => {
    expect(run("[[Plain Page|  my label ]]").markdown).toBe("[[plain-page|  my label ]]");
  });

  it("keeps the displayed target for an empty label", () => {
    expect(run("[[Plain Page|]]").markdown).toBe("[[plain-page|Plain Page]]");
  });

  it("resolves by title and by alias", () => {
    expect(run("[[Argo CD Ownership Model]] [[Argo CD]]").markdown)
      .toBe("[[argo-cd-ownership|Argo CD Ownership Model]] [[argo-cd-ownership|Argo CD]]");
  });

  it("accepts a trailing .md on the target", () => {
    expect(run("[[Plain Page.md]]").markdown).toBe("[[plain-page|Plain Page.md]]");
  });
});

describe("canonicalizeWikilinks change records", () => {
  it("records each actual rewrite in order with its destination path", () => {
    const result = run("[[Plain Page]]\n[[Argo CD|x]] [[plain-page]] [[Nowhere]]");
    expect(result.changes).toEqual([
      { line: 1, from: "Plain Page", to: "plain-page", destination: "wiki/concepts/plain-page.md" },
      { line: 2, from: "Argo CD", to: "argo-cd-ownership", destination: "wiki/concepts/argo-cd-ownership.md" },
    ]);
  });

  it("returns the input itself and no changes when nothing is rewritten", () => {
    const text = "[[plain-page]] [[Nowhere]]";
    const result = run(text);
    expect(result.markdown).toBe(text);
    expect(result.changes).toEqual([]);
  });

  it("exports an integer algorithm version", () => {
    expect(Number.isInteger(CANONICALIZE_WIKILINKS_ALGORITHM_VERSION)).toBe(true);
  });
});

describe("canonicalizeWikilinks compatibility", () => {
  it("leaves a link that already names a filename stem, canonical or not", () => {
    const text = "[[plain-page]] [[plain-page|Plain]] [[Legacy Name]]";
    const result = run(text);
    expect(result.markdown).toBe(text);
    expect(result.diagnostics).toEqual([]);
  });

  it("leaves an unchanged document byte-identical", () => {
    const text = "No links here.\n\n```\n[[Plain Page]]\n```\n";
    expect(run(text).markdown).toBe(text);
  });

  it("leaves code, escapes and Markdown link contexts alone", () => {
    const text = [
      "`[[Plain Page]]`", "\\[[Plain Page]]", "[text [[Plain Page]]](https://x.test)",
      "", "[a]: <[[Plain Page]]>", "", "```", "[[Plain Page]]", "```",
    ].join("\n");
    const result = run(text);
    expect(result.markdown).toBe(text);
    expect(result.diagnostics).toEqual([]);
  });

  it("does not guess by prefix or case", () => {
    const result = run("[[argo]] [[PLAIN PAGE-x]]");
    expect(result.markdown).toBe("[[argo]] [[PLAIN PAGE-x]]");
    expect(result.diagnostics.map((d) => d.reason)).toEqual(["missing", "missing"]);
  });

  it("leaves heading and block fragments unchanged without a diagnostic", () => {
    const text = "[[Plain Page#Intro]] [[Plain Page^abc]]";
    const result = run(text);
    expect(result.markdown).toBe(text);
    expect(result.diagnostics).toEqual([]);
  });
});

describe("canonicalizeWikilinks diagnostics and inventory", () => {
  it("reports a missing target with its line and leaves it", () => {
    const result = run("a\n\nsee [[Nowhere]]");
    expect(result.markdown).toBe("a\n\nsee [[Nowhere]]");
    expect(result.diagnostics).toEqual([{ target: "Nowhere", line: 3, reason: "missing" }]);
  });

  it("reports titles shared by two pages as ambiguous", () => {
    const pages = [{ path: "a/one.md", title: "Same" }, { path: "a/two.md", title: "Same" }];
    const result = run("[[Same]]", pages);
    expect(result.markdown).toBe("[[Same]]");
    expect(result.diagnostics).toEqual([{ target: "Same", line: 1, reason: "ambiguous" }]);
  });

  it("never emits a qualified path for a shared stem", () => {
    const pages = [{ path: "concepts/dup.md" }, { path: "queries/dup.md" }, { path: "concepts/x.md", title: "Dup" }];
    const result = run("[[dup]] [[Dup]]", pages);
    expect(result.markdown).toBe("[[dup]] [[Dup]]");
    expect(result.diagnostics.map((d) => d.reason)).toEqual(["ambiguous", "ambiguous"]);
  });

  it("keeps a qualified link that names an inventory path", () => {
    const pages = [{ path: "concepts/dup.md" }, { path: "queries/dup.md" }];
    const result = run("[[queries/dup]]", pages);
    expect(result.markdown).toBe("[[queries/dup]]");
    expect(result.diagnostics).toEqual([]);
  });

  it("ignores inventory entries that are not safe Markdown files", () => {
    const bad = ["../outside.md", "/abs.md", "a/../b.md", "notes.txt", "a\\b.md", "x/.md", "a//b.md", "a/c|d.md"];
    const pages = bad.map((path) => ({ path, title: "Hidden" }));
    const result = run("[[Hidden]] [[outside]]", pages);
    expect(result.markdown).toBe("[[Hidden]] [[outside]]");
    expect(result.diagnostics.map((d) => d.reason)).toEqual(["missing", "missing"]);
  });

  it("resolves only against the supplied inventory", () => {
    expect(run("[[Plain Page]]", []).diagnostics).toEqual([{ target: "Plain Page", line: 1, reason: "missing" }]);
  });
});

describe("canonicalizeWikilinks tables", () => {
  const ROW = "| [[Plain Page]] | other |";

  it("keeps a table row one row with the same link and label", () => {
    const { markdown, changes } = run(`| a | b |\n| - | - |\n${ROW}\n`);
    expect(changes).toHaveLength(1);
    const row = markdown.split("\n")[2]!;
    expect(row).toBe("| [[plain-page\\|Plain Page]] | other |");
    const [link] = findWikilinks(markdown);
    expect([link!.target, link!.label]).toEqual(["plain-page", "Plain Page"]);
  });

  it("keeps an already escaped separator escaped and the label verbatim", () => {
    const text = "| a | b |\n| - | - |\n| [[Plain Page\\| my label]] | x |\n";
    const { markdown } = run(text);
    expect(markdown).toBe("| a | b |\n| - | - |\n| [[plain-page\\| my label]] | x |\n");
    expect(findWikilinks(markdown)[0]!.label).toBe("my label");
  });

  it("still writes a raw separator outside a table", () => {
    expect(run("See [[Plain Page]] and | a pipe.").markdown).toBe("See [[plain-page|Plain Page]] and | a pipe.");
  });
});

describe("canonicalizeWikilinks mixed documents and cost", () => {
  const TABLE = "| a | b |\n| - | - |\n| [[Plain Page]] | [[Argo CD\\|x]] |\n";

  it("escapes only inside the table in a document that also has pipes and links outside it", () => {
    const text = `See [[Plain Page]] and [[Argo CD|label]] | here.\n\n${TABLE}\nAfter [[Plain Page]].\n`;
    const { markdown } = run(text);
    expect(markdown).toBe(
      "See [[plain-page|Plain Page]] and [[argo-cd-ownership|label]] | here.\n\n"
      + "| a | b |\n| - | - |\n| [[plain-page\\|Plain Page]] | [[argo-cd-ownership\\|x]] |\n\nAfter [[plain-page|Plain Page]].\n",
    );
    const links = findWikilinks(markdown);
    expect(links.map((l) => [l.target, l.label])).toEqual([
      ["plain-page", "Plain Page"], ["argo-cd-ownership", "label"],
      ["plain-page", "Plain Page"], ["argo-cd-ownership", "x"], ["plain-page", "Plain Page"],
    ]);
  });

  it("leaves a link verbatim only when line numbering is ambiguous next to a table", () => {
    const text = `${TABLE}\r[[Plain Page]]`;
    expect(run(text).changes).toEqual([]);
    expect(run("a\r[[Plain Page]]").changes).toHaveLength(1);
  });

  it("parses the document a constant number of times however many links it has", () => {
    const parse = spyOn(MarkdownItClass.prototype, "parse");
    const parsesFor = (links: number): number => {
      parse.mockClear();
      const text = Array.from({ length: links }, () => "see [[Plain Page]] and [[Argo CD|label]].").join("\n\n");
      expect(run(text).changes).toHaveLength(links * 2);
      return parse.mock.calls.length;
    };
    const small = parsesFor(10);
    expect(small).toBeGreaterThan(0);
    expect(parsesFor(400)).toBe(small);
    parse.mockRestore();
  });

  it("does not parse a document without a pipe for table detection", () => {
    const withPipe = spyOn(MarkdownItClass.prototype, "parse");
    run("see [[Plain Page]].");
    const without = withPipe.mock.calls.length;
    withPipe.mockClear();
    run("see [[Plain Page]] |.");
    expect(withPipe.mock.calls.length).toBe(without + 1);
    withPipe.mockRestore();
  });
});

describe("canonicalizeWikilinks collisions and unsafe targets", () => {
  it("does not let a top-level path bypass a duplicated stem", () => {
    const pages = [{ path: "dup.md" }, { path: "a/dup.md" }];
    const result = run("[[dup]] [[a/dup]]", pages);
    expect(result.markdown).toBe("[[dup]] [[a/dup]]");
    expect(result.diagnostics).toEqual([{ target: "dup", line: 1, reason: "ambiguous" }]);
  });

  it("treats stems differing by case or Unicode form as one name", () => {
    const pages = [{ path: "a/Foo.md" }, { path: "b/foo.md" }, { path: "c/caf\u00e9.md" }, { path: "d/cafe\u0301.md" }];
    const result = run("[[FOO!]] [[caf\u00e9!]]", pages);
    expect(result.markdown).toBe("[[FOO!]] [[caf\u00e9!]]");
    expect(result.diagnostics.map((d) => d.reason)).toEqual(["ambiguous", "ambiguous"]);
    expect(run("[[foo]]", pages).changes).toEqual([]);
  });

  it("refuses traversal, absolute and drive targets before normalizing them", () => {
    const pages = [{ path: "wiki/plain-page.md" }, { path: "cfoo.md" }, { path: "x.md" }];
    for (const target of ["../x", "a/../x", "/x", "C:\\foo", "C:/foo", "a\\x", "./x", "."]) {
      const result = run(`[[${target}]]`, pages);
      expect(result.markdown).toBe(`[[${target}]]`);
      expect(result.diagnostics.map((d) => d.reason)).toEqual(["missing"]);
    }
  });
});

describe("canonicalizeWikilinks literal collisions and drive syntax", () => {
  it("reports an exact stem that case-collides with another file as ambiguous", () => {
    const result = run("[[Foo]]", [{ path: "a/Foo.md" }, { path: "b/foo.md" }]);
    expect(result.markdown).toBe("[[Foo]]");
    expect(result.diagnostics).toEqual([{ target: "Foo", line: 1, reason: "ambiguous" }]);
  });

  it("refuses drive-relative targets but not a title with a colon and space", () => {
    const pages = [{ path: "cfoo.md" }, { path: "q-why.md", title: "Q: Why" }];
    expect(run("[[C:foo]]", pages).diagnostics.map((d) => d.reason)).toEqual(["missing"]);
    expect(run("[[C:foo]]", pages).markdown).toBe("[[C:foo]]");
    expect(run("[[Q: Why]]", pages).markdown).toBe("[[q-why|Q: Why]]");
  });
});

describe("canonicalizeWikilinksByFilename (incomplete inventory)", () => {
  it("leaves .md and slash-qualified targets untouched", () => {
    const pages = [{ path: "wiki/concepts/foo.md" }];
    const text = "[[Foo.md]] [[wiki/concepts/foo]] [[Foo]]";
    expect(canonicalizeWikilinksByFilename(text, pages).markdown).toBe("[[Foo.md]] [[wiki/concepts/foo]] [[foo|Foo]]");
    expect(canonicalizeWikilinks("[[Foo.md]]", pages).markdown).toBe("[[foo|Foo.md]]");
  });

  it("resolves by filename slug only, never by title or alias", () => {
    const pages = [{ path: "wiki/concepts/odd-slug.md", title: "Foo", aliases: ["Bar"] }, { path: "wiki/concepts/baz.md" }];
    const result = canonicalizeWikilinksByFilename("[[Foo]] [[Bar]] [[Baz]]", pages);
    expect(result.markdown).toBe("[[Foo]] [[Bar]] [[baz|Baz]]");
  });
});

describe("canonicalizeWikilinks wiring", () => {
  it("builds a filename-only inventory from the offered link targets", () => {
    const pages = pagesFromLinkTargets(["Plain Page", "[[odd-slug|Odd Title]]"]);
    expect(pages).toEqual([{ path: "wiki/concepts/plain-page.md" }, { path: "wiki/concepts/odd-slug.md" }]);
    expect(canonicalizeWikilinksByFilename("[[Odd Title]] [[Plain Page]]", pages).markdown)
      .toBe("[[Odd Title]] [[plain-page|Plain Page]]");
  });

  it("is exported by the built SDK entry point", async () => {
    // Loaded by computed URL: the build output is absent when static analysis runs before the build.
    const built = await import(pathToFileURL(path.resolve(import.meta.dir, "../dist/index.js")).href);
    expect(built.canonicalizeWikilinks("[[Plain Page]]", PAGES).markdown).toBe("[[plain-page|Plain Page]]");
  });
});
