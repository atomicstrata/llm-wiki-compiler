/**
 * @file Splitting a long source into sections, and showing a page only the
 * sections it needs under the source's own line numbers.
 */
import { describe, expect, it } from "bun:test";
import { normalizeCitationsInBody } from "../src/compiler/citation-normalize.js";
import { budgetSlices, formatSlices, numberSlice, sourceSlice } from "../src/compiler/prompt-budget.js";
import { fitPageRequest, fitSourceRequest, requiredSourceBytes } from "../src/compiler/prompt-fit.js";
import { assertSectionOptions, joinSpans, spansFit, splitText } from "../src/compiler/source-sections.js";
import { requestBytes, utf8Bytes, withPromptLimit } from "../src/utils/prompt-limit.js";

const lines = (count: number, text: string): string => Array.from({ length: count }, (_, line) => `${text} ${line + 1}`).join("\n");
const textsOf = (text: string, size: number): string[] => splitText(text, size).map(({ start, end }) => text.slice(start, end));

describe("splitting a source", () => {
  const TEXTS = {
    prose: lines(900, "A line of prose"),
    "no line breaks": "word ".repeat(3_000),
    "no breaks at all": "漢字😀".repeat(1_500),
    "one very long line": `${lines(20, "short")}\n${"x".repeat(9_000)}\n${lines(20, "short")}`,
    "Windows line ends": lines(300, "A paragraph").replaceAll("\n", "\r\n\r\n"),
  };

  it.each(Object.entries(TEXTS))("covers the text exactly, within the size, in a bounded number: %s", (_name, text) => {
    for (const size of [1_000, 1_001, 2_500]) {
      const sections = textsOf(text, size);
      expect(sections.join("")).toBe(text);
      for (const section of sections) expect(utf8Bytes(section)).toBeLessThanOrEqual(size);
      for (const section of sections.slice(0, -1)) expect(utf8Bytes(section)).toBeGreaterThan(size / 2 - 4);
      // A character split in two would come back from UTF-8 as something else.
      for (const section of sections) expect(Buffer.from(section, "utf-8").toString("utf-8")).toBe(section);
    }
  });

  it("starts a section at a heading, else after a blank line, else at a line", () => {
    const body = lines(40, "Some text on line");
    expect(textsOf(`${body}\n\nA paragraph.\n## Next\n${body}`, 1_000)[1]).toStartWith("## Next");
    expect(textsOf(`${body}\n\nA paragraph.\nMore.\n${body}`, 1_000)[1]).toStartWith("A paragraph.");
    expect(textsOf(`${body}\n${body}`, 1_000)[1]).toMatch(/^Some text on line \d+\n/);
  });

  it("leaves a text of exactly the size whole", () => {
    expect(splitText("a".repeat(1_000), 1_000)).toEqual([{ start: 0, end: 1_000 }]);
    expect(splitText("a".repeat(1_001), 1_000)).toHaveLength(2);
  });

  it("refuses a size it cannot use, and a ceiling per source", () => {
    for (const sectionBytes of [0, 999, 1_000.5, Number.NaN]) expect(() => assertSectionOptions({ sectionBytes })).toThrow("at least 1000");
    expect(() => assertSectionOptions({ sectionBytes: 1_000, maxConceptsPerSource: 5 })).toThrow("cannot be combined with maxConceptsPerSource");
    expect(() => assertSectionOptions({ maxConceptsPerSource: 5 })).not.toThrow();
  });
});

describe("the parts of a source a page is given", () => {
  const text = lines(100, "line");
  /** The span of source lines `from` to `to`, line breaks included. */
  const spanOf = (from: number, to: number) => ({ start: text.indexOf(`line ${from}\n`), end: text.indexOf(`line ${to + 1}\n`) });

  it("joins parts that touch or overlap, in order", () => {
    expect(joinSpans([{ start: 9, end: 12 }, { start: 0, end: 4 }, { start: 4, end: 6 }])).toEqual([{ start: 0, end: 6 }, { start: 9, end: 12 }]);
  });

  it("keeps the source's line numbers and marks what is not shown", () => {
    const shown = numberSlice(sourceSlice("a.md", text, [spanOf(9, 11), spanOf(50, 51)]));
    expect(shown).toBe(" 9 | line 9\n10 | line 10\n11 | line 11\n[…lines not shown…]\n50 | line 50\n51 | line 51");
  });

  it("shows one long line's part under that line's number", () => {
    const long = `first\n${"x".repeat(50)}END`;
    expect(numberSlice(sourceSlice("a.md", long, [{ start: 40, end: long.length }]))).toBe(`2 | ${"x".repeat(16)}END`);
  });

  it("accepts a saved part only when it can be shown from the text", () => {
    expect(spansFit("a😀b", [{ start: 0, end: 1 }, { start: 3, end: 4 }])).toBe(true);
    const wrong = [[], [{ start: 0, end: 5 }], [{ start: 2, end: 4 }], [{ start: 0, end: 2 }], [{ start: 1, end: 1 }], [{ start: -1, end: 1 }], [{ start: 3, end: 4 }, { start: 0, end: 1 }]];
    for (const spans of wrong) expect(spansFit("a😀b", spans)).toBe(false);
  });

  it("repairs a bare line citation only when every line of it was shown", () => {
    const shown = formatSlices([sourceSlice("a.md", text, [spanOf(10, 20), spanOf(60, 70)])]);
    const cited = (marker: string): string => normalizeCitationsInBody(`Text ^[${marker}]`, ["a.md"], shown);
    for (const lineRange of ["10", "12-20", "60-61, 15"]) expect(cited(lineRange)).toBe(`Text ^[a.md:${lineRange}]`);
    for (const lineRange of ["5", "21", "40", "15-65", "71", "20-12", "99"]) expect(cited(lineRange)).toBe("Text");
  });

  it("keeps only the file of a citation that names it and lines that were not shown", () => {
    const shown = formatSlices([sourceSlice("a.md", text, [spanOf(10, 20), spanOf(60, 70)]), sourceSlice("b.md", text)]);
    const cited = (marker: string): string => normalizeCitationsInBody(`Text ^[${marker}]`, ["a.md", "b.md"], shown, false, new Set(["a.md"]));
    for (const seen of ["a.md:12-20", "a.md#L60-L61", "a.md:15", "a.md", "b.md:40", "b.md:999"]) expect(cited(seen)).toBe(`Text ^[${seen}]`);
    for (const unseen of ["a.md:40", "a.md:15-65", "a.md:15- 65", "a.md:12, 40", "a.md#L40-L41", "a.md#L40"]) expect(cited(unseen)).toBe("Text ^[a.md]");
    expect(cited("a.md:40, b.md:3")).toBe("Text ^[a.md, b.md:3]");
  });

  it("counts exactly what a limit cuts from several parts of one long line", async () => {
    const line = `${"x".repeat(1_000)}${"y".repeat(1_000)}${"z".repeat(1_000)}`;
    const slice = sourceSlice("a.md", line, [{ start: 0, end: 1_000 }, { start: 2_000, end: 3_000 }]);
    const parts = { slug: "topic", concept: "Topic", sourceSlices: [slice], combinedContent: formatSlices([slice]), existingPage: "", relatedPages: [] };
    const whole = requestBytes(fitPageRequest(parts).request);
    for (let less = 1; less < 1_300; less += 1) {
      const { combinedContent, leftOut } = await withPromptLimit(whole - less, async () => fitPageRequest(parts));
      expect({ less, bytes: leftOut![0]!.bytes }).toEqual({ less, bytes: 2_000 - combinedContent.match(/[xz]/g)!.length });
    }
    expect(formatSlices([slice])).toContain("x\n[…rest of the line not shown…]\n1 | z");
  });

  it("reports only text of those parts when a limit cuts them", async () => {
    const slice = sourceSlice("a.md", text, [spanOf(10, 40), spanOf(60, 90)]);
    const parts = { slug: "topic", concept: "Topic", sourceSlices: [slice], combinedContent: formatSlices([slice]), existingPage: "", relatedPages: [] };
    const whole = requestBytes(fitPageRequest(parts).request);
    const { combinedContent, leftOut } = await withPromptLimit(whole - 300, async () => fitPageRequest(parts));
    const last = Number(combinedContent.match(/line (\d+)\n\[…cut to fit…\]$/)![1]);
    expect(last).toBeGreaterThan(60);
    const missing = slice.content.slice(slice.content.indexOf(`line ${last}\n`) + `line ${last}`.length);
    expect(leftOut).toEqual([{ prompt: "page", name: "topic", part: "source-text", from: "a.md", bytes: missing.length }]);
  });

  it("keeps the shared character budget within those parts", () => {
    const slice = sourceSlice("a.md", text.repeat(400), [{ start: 0, end: 150_000 }, { start: 200_000, end: 260_000 }]);
    const [cut] = budgetSlices("Topic", [slice]);
    expect(cut!.cutBytes).toBe(10_000);
    const shown = numberSlice(cut!);
    expect(shown).toContain("[…rest of the line not shown…]");
    // The notice that text was cut has no line number, so it cannot be cited.
    expect(shown.split("\n").at(-3)).toMatch(/^\d+ \| /);
    expect(shown.split("\n").at(-1)).toStartWith("[…truncated");
  });
});

describe("the request that reads one section", () => {
  const index = "## Concepts\n\n- **[[page|Page]]** — A summary of the page.\n";
  const part = { number: 2, count: 3, found: ["Graph", "Tree"] };
  const read = () => fitSourceRequest("a.md", "SECTION TEXT", index, [], part);

  it("says which part it is, asks for a most instead of 3-8 concepts, and lists the titles found before", () => {
    const { system } = read();
    expect(system).toContain("This is part 2 of 3 of the document.");
    expect(system).toContain('Earlier concepts (data): ["Graph","Tree"]');
    expect(system).toContain("at most 8 new ones");
    expect(system).not.toContain("3-8");
    expect(fitSourceRequest("a.md", "SECTION TEXT", index, [], { ...part, number: 1, found: [] }).system).not.toContain("Earlier concepts");
  });

  it("asks about earlier slugs for this part only", () => {
    const { system, tools } = fitSourceRequest("a.md", "SECTION TEXT", index, ["old"], part);
    expect(system).toContain("List the exact slug of every other one in withdrawn_slugs.");
    expect(system).not.toContain("Only if the source no longer supports");
    expect(JSON.stringify(tools)).toContain("this part of the source does not support");
  });

  it("prefers earlier titles to the index's summaries, also when the index is very short", async () => {
    const short = "- **[[map|Map]]** — A long summary of the page about maps and how to read them.\n";
    const titlesAndNames = requestBytes(fitSourceRequest("a.md", "SECTION TEXT", "- **[[map|Map]]**", [], part));
    const { system } = await withPromptLimit(titlesAndNames, async () => fitSourceRequest("a.md", "SECTION TEXT", short, [], part));
    expect(system).toContain('["Graph","Tree"]');
    expect(system).toContain("- **[[map|Map]]**");
    expect(system).not.toContain("A long summary");
  });

  it("gives up earlier titles last, and never needs more than was checked beforehand", async () => {
    const least = requiredSourceBytes("SECTION TEXT", index, [], part);
    const { system, leftOut } = await withPromptLimit(least, async () => fitSourceRequest("a.md", "SECTION TEXT", index, [], part));
    expect(system).toContain("SECTION TEXT");
    expect(system).not.toContain("Graph");
    expect(leftOut!.map(({ part: lost }) => lost)).toContain("earlier-titles");
    const roomier = await withPromptLimit(requestBytes(read()) - 1, async () => fitSourceRequest("a.md", "SECTION TEXT", index, [], part));
    expect(roomier.system).toContain('["Graph","Tree"]');
    await expect(withPromptLimit(least - 1, async () => fitSourceRequest("a.md", "SECTION TEXT", index, [], part))).rejects.toThrow("maxPromptBytes");
  });
});
