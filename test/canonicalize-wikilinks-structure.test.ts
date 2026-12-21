/**
 * @file test/canonicalize-wikilinks-structure.test.ts
 * @description An inserted alias `|` must never change how the document parses.
 * A paragraph line followed by a delimiter-looking line such as `---|---`
 * becomes a table header once the link carries a `|`, which swallows the
 * links. The helper then returns its input unchanged. Witnessed with the
 * production recognizer, not a re-implementation. Synthetic content only.
 */

import { describe, it, expect } from "bun:test";
import { canonicalizeWikilinks, type WikilinkPage } from "../src/index.js";
import { findWikilinks } from "../src/wiki/wikilinks.js";

const PAGES: WikilinkPage[] = [
  { path: "wiki/concepts/argo-cd-ownership.md", title: "Argo CD Ownership", aliases: ["Argo CD"] },
  { path: "wiki/concepts/kubernetes.md", title: "Kubernetes" },
];

const TABLE_TRAPS: Array<[string, string, number]> = [
  ["a bare delimiter row", "[[Argo CD]]\n---|---\n", 1],
  ["a spaced delimiter row", "Deployed with [[Argo CD]]\n-- | --\n", 1],
  ["two links and a three-column delimiter", "[[Argo CD]] and [[Kubernetes]]\n---|---|---\n", 2],
];

describe("canonicalizeWikilinks keeps the document structure", () => {
  for (const [name, input, count] of TABLE_TRAPS) {
    it(`returns the input unchanged for ${name}`, () => {
      expect(findWikilinks(input).length).toBe(count);
      const result = canonicalizeWikilinks(input, PAGES);
      expect(result.markdown).toBe(input);
      expect(result.changes).toEqual([]);
      expect(findWikilinks(result.markdown).length).toBe(count);
    });
  }

  it("still rewrites a link that no delimiter row follows", () => {
    const result = canonicalizeWikilinks("[[Argo CD]]\nplain text\n", PAGES);
    expect(result.markdown).toBe("[[argo-cd-ownership|Argo CD]]\nplain text\n");
    expect(findWikilinks(result.markdown).map((link) => link.target)).toEqual(["argo-cd-ownership"]);
    expect(result.changes.length).toBe(1);
  });

  it("still rewrites inside a real table", () => {
    const input = "| a | b |\n|---|---|\n| [[Argo CD]] | x |\n";
    const result = canonicalizeWikilinks(input, PAGES);
    expect(result.markdown).toContain("[[argo-cd-ownership\\|Argo CD]]");
    expect(result.changes.length).toBe(1);
  });
});
