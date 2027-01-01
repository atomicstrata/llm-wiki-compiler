/**
 * @file test/title-mentions.test.ts
 * @description Linking rules out most titles by looking up their words before
 * it searches for them. That must never lose a title the search would find, so
 * `mentionedIn` is compared here with one plain regular expression per title.
 */

import { describe, expect, it } from "bun:test";
import { mentionedIn } from "../src/compiler/resolver.js";

/** Whether `text` has `title` between separators, asked of the regular expression engine alone. */
function plainSearch(text: string, title: string): boolean {
  const inWord = "[^\\s,.:;!?()\\[\\]{}/\"']";
  const literal = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<!${inWord})${literal}(?!${inWord})`, "i").test(text);
}

/** Words and separators that differ in case only, look alike, or mean something in a regular expression. */
const PIECES = [
  "blue", "Blue", "xBlue", "C++", "a.b", "$&", "K", "k", "\u212a", "S", "s", "\u017f", "SS", "ß", "ẞ", "Σ", "σ", "ς",
  "İ", "i", "ı", "ǆ", "ǅ", "ŉ", "ﬁ", "𐐀", "𐐨", "\ud801", " ", " ", " ", "  ", "\n", "\u00a0", "/", "(", ")", "[[", "]]", ".", "'", "-",
];
const CASES = 20_000;
const LONGEST_TITLE = 4;
const LONGEST_TEXT = 12;

/** The same numbers in every run. */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

describe("the titles a text mentions", () => {
  it.each([
    { title: "Blue Blue", text: "xBlue Blue Blue", mentioned: true },
    { title: "working memory", text: "On WORKING MEMORY.", mentioned: true },
    { title: "Σ", text: "ς", mentioned: true },
    { title: "\u212a", text: "k", mentioned: false },
    { title: "ß", text: "SS", mentioned: false },
    { title: "Working Memory", text: "Working\nMemory", mentioned: false },
    { title: "Memory", text: "Memoryless", mentioned: false },
    { title: "(AI)", text: "The [(AI)]", mentioned: true },
    { title: " ", text: "a   b", mentioned: true },
  ])("$title in $text: $mentioned", ({ title, text, mentioned }) => {
    expect(mentionedIn(text)({ slug: "page", title })).toBe(mentioned);
    expect(plainSearch(text, title)).toBe(mentioned);
  });

  it("are the ones a plain search finds, for thousands of generated titles and texts", () => {
    const next = numbers(424);
    const join = (longest: number): string => Array.from({ length: 1 + next(longest) }, () => PIECES[next(PIECES.length)]).join("");
    const found = { yes: 0, no: 0 };
    for (let i = 0; i < CASES; i++) {
      const [title, text] = [join(LONGEST_TITLE), join(LONGEST_TEXT)];
      const expected = plainSearch(text, title);
      found[expected ? "yes" : "no"] += 1;
      if (mentionedIn(text)({ slug: "page", title }) !== expected) throw new Error(`${JSON.stringify(title)} in ${JSON.stringify(text)}: expected ${expected}`);
    }
    expect(Math.min(found.yes, found.no)).toBeGreaterThan(CASES / 100);
  });
});
