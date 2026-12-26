/**
 * @file The summary a page takes from its own body: one plain sentence, whatever
 * markup the page opens with.
 */
import { describe, expect, it } from "bun:test";
import { openingSentence } from "../src/compiler/page-summary.js";

describe("openingSentence", () => {
  it.each([
    ["the first sentence", "Tariffs are taxes. They are old.", "Tariffs are taxes."],
    ["no heading, list or code", "# Tariffs\n\n- one\n- two\n\n```\nCode. Here.\n\nMore. Code.\n```\n\nTariffs are taxes.", "Tariffs are taxes."],
    ["no citations", "Tariffs are taxes ^[law.md:1-2, a b.md]. They are old. ^[law.md]", "Tariffs are taxes."],
    ["link text, not link targets", "A **[[tariff-act|Tariff Act]]** is a [law](https://x.test/a.b) about `tax`. More.", "A Tariff Act is a law about tax."],
    ["one line", "Tariffs are\ntaxes on goods.", "Tariffs are taxes on goods."],
    ["decimals inside a sentence", "The rate is 2.5 percent. It rose.", "The rate is 2.5 percent."],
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
