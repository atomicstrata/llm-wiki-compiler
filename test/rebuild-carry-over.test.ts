/**
 * @file What a rebuild may take over: the summary a page takes from its own body
 * (one plain sentence, whatever markup the page opens with), the tags a source's
 * own words support, and the page names of an index.
 */
import { describe, expect, it } from "bun:test";
import { withoutSavedText } from "../src/compiler/extraction-snapshot.js";
import { withoutSummaries } from "../src/compiler/indexgen.js";
import { openingSentence } from "../src/compiler/page-summary.js";

describe("openingSentence", () => {
  it.each([
    ["the first sentence", "Tariffs are taxes. They are old.", "Tariffs are taxes."],
    ["no heading, list or code", "# Tariffs\n\n- one\n- two\n\n```\nCode. Here.\n\nMore. Code.\n```\n\nTariffs are taxes.", "Tariffs are taxes."],
    ["no citations", "Tariffs are taxes ^[law.md:1-2, a b.md]. They are old. ^[law.md]", "Tariffs are taxes."],
    ["link text, not link targets", "A **[[tariff-act|Tariff Act]]** is a [law](https://x.test/a.b) about `tax`. More.", "A Tariff Act is a law about tax."],
    ["one line", "Tariffs are\ntaxes on goods.", "Tariffs are taxes on goods."],
    ["decimals inside a sentence", "The rate is 2.5 percent. It rose.", "The rate is 2.5 percent."],
    ["a whole sentence with abbreviations", "The U.S. Government taxes e.g. steel, per Dr. Lee. It pays.", "The U.S. Government taxes e.g. steel, per Dr. Lee."],
    ["a sentence that ends in a question", "Why tax? Because.", "Why tax?"],
    ["a sentence without spaces after it", "关税是一种税。它很古老。", "关税是一种税。"],
    ["text without an end", "Tariffs in general", "Tariffs in general"],
    ["nothing when there is no prose", "# Tariffs\n\n- one\n", ""],
  ])("gives %s", (_what, body, expected) => {
    expect(openingSentence(body)).toBe(expected);
  });

  it("shortens a very long sentence at a word", () => {
    const summary = openingSentence(`${"word ".repeat(100)}end.`);
    expect(summary.length).toBeLessThanOrEqual(240);
    expect(summary.endsWith("word…")).toBe(true);
  });
});

describe("withoutSavedText", () => {
  it.each([
    ["C is a programming language.", ["C++", "C#", "C--", "C"], ["C"]],
    ["Written in C++, C-- and C#.", ["C++", "C#", "C--", "C"], ["C++", "C#", "C--"]],
    ["C-- compiler design. In C, compilers vary.", ["c-compiler", "C--", "c-compilers"], ["C--"]],
    ["Uses .NET and Node.js -- tariff--free.", [".NET", "node.js", "Tariff", "js-tariff-free", "net"], [".NET", "node.js", "Tariff", "js-tariff-free", "net"]],
    ["编程语言 C++，データベース。", ["编程语言-C", "编程语言-C++", "语言", "データ", "C"], ["编程语言-C++", "语言", "データ"]],
    ["编程语言 C--的设计", ["编程语言-C", "编程语言-C--", "C"], ["编程语言-C--"]],
    ["Full width Ｃ＋＋, sharp C♯, cafe\u0301.", ["C", "C++", "café", "cafe"], ["C++", "café"]],
    ["Machine learning, and state-of-the-art tools.", ["machine-learning", "State of the art", "learn", "tooling"], ["machine-learning", "State of the art"]],
    ["关税是一种税。", ["关税", "钢铁"], ["关税"]],
    ["Nothing fits.", ["tariff", "-"], undefined],
  ])("keeps only the tags written in %j", (source, tags, expected) => {
    const [kept] = withoutSavedText([{ concept: "Idea", summary: "Saved.", is_new: false, tags }], source);
    expect(kept).toEqual({ concept: "Idea", summary: "", is_new: false, ...(expected ? { tags: expected } : {}) });
  });
});

describe("withoutSummaries", () => {
  it.each(["\n", "\r\n"])("keeps the page names alone with line ends %j", (end) => {
    const index = ["# Knowledge Wiki", "", "- **[[a|A — b]]** — Secret one.", "Secret two.", "- **[[t|Tariff [2025] 40%]]** — Secret", "- **[B](b.md)** — Secret", "- **[[c|C]]** — "].join(end);
    expect(withoutSummaries(index)).toBe("- **[[a|A — b]]**\n- **[[c|C]]**");
  });
});
