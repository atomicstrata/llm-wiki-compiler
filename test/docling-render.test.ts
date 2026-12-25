/**
 * @file test/docling-render.test.ts
 * @description Docling's JSON becomes the same page-marked text our own PDF reader
 * writes, with tables kept as tables, so page citations keep working.
 */

import { describe, expect, it } from "bun:test";
import { renderDoclingDocument } from "../src/ingest/docling/document.js";
import { doclingDocument, tableCell } from "./fixtures/docling-document.js";

const EXPECTED = `## Pier repairs

- North pier
2. South pier

Table 1. Costs by year

| Item | 2025 | 2026 |
| --- | --- | --- |
| Piles \\| steel | 120 | 95 |
| Deck boards |  | 40 |

In thousands.

-- 1 of 3 --

Figure 1. The north pier

c = a + b

-- 2 of 3 --

[A table on this page has no text to read.]

-- 3 of 3 --`;

describe("renderDoclingDocument", () => {
  it("writes every part on its own page, in reading order, without page headers", () => {
    expect(renderDoclingDocument(JSON.stringify(doclingDocument()))).toEqual({ content: EXPECTED, pages: 3, hasText: true });
  });

  it("repeats a wide cell over its columns, and keeps both texts when two cells share a place", () => {
    const other = doclingDocument();
    const { data } = (other.tables as { data: { table_cells: object[] } }[])[0]!;
    data.table_cells = [tableCell(0, 0, "Costs", 3), tableCell(1, 1, "low"), tableCell(1, 1, "high"), tableCell(2, 2, "last")];
    const { content } = renderDoclingDocument(JSON.stringify(other));
    expect(content).toContain("| Costs | Costs | Costs |\n| --- | --- | --- |\n|  | low high |  |\n|  |  | last |");
  });

  // Docling starts the second part one place after the length of the first, even when it drops a hyphen or adds no space.
  it.each([
    ["each part on its own page", "The pier and found it broken.", 13, "The pier and", "found it broken."],
    ["a split word whole where it began", "The foundation is sound.", 11, "The foundation", "is sound."],
    ["a word with its own hyphen whole", "The X-ray shows it.", 7, "The X-ray", "shows it."],
    ["characters outside the basic range", "A😀😀 Today", 4, "A😀😀", "Today"],
  ])("puts %s when a paragraph crosses pages", (_name, words, start, first, second) => {
    const other = doclingDocument();
    Object.assign((other.texts as object[])[7]!, { label: "text", text: words, prov: [{ page_no: 2, charspan: [0, start - 1] }, { page_no: 3, charspan: [start, 99] }] });
    const { content } = renderDoclingDocument(JSON.stringify(other));
    expect(content).toContain(`\n\n${first}\n\n-- 2 of 3 --\n\n${second}\n\n[A table`);
  });

  it("writes the contents of a cell once, wherever Docling keeps them", () => {
    const other = doclingDocument();
    const { data, children } = (other.tables as { data: { table_cells: object[] }; children: object[] }[])[0]!;
    (other.texts as object[]).push({ label: "text", text: "Sprocket", prov: [{ page_no: 1 }] }, { label: "text", text: "Only below", prov: [{ page_no: 1 }] });
    (other.texts as object[]).push({ label: "text", text: "Serial 42", prov: [{ page_no: 1 }] });
    (other.groups as object[]).push({ label: "unspecified", children: [{ $ref: "#/texts/8" }, { $ref: "#/texts/10" }] });
    children.push({ $ref: "#/groups/1" }, { $ref: "#/texts/9" });
    data.table_cells.push({ ...tableCell(2, 1, "Sprocket"), ref: { $ref: "#/groups/1" } }, { ...tableCell(1, 0, ""), ref: { $ref: "#/texts/9" } });
    const { content } = renderDoclingDocument(JSON.stringify(other));
    expect(content.split("Sprocket")).toHaveLength(2);
    expect(content.split("Only below")).toHaveLength(2);
    expect(content.split("Serial 42")).toHaveLength(2);
  });

  it("keeps a caption that repeats the words of its cell", () => {
    const other = doclingDocument();
    const { data, children } = (other.tables as { data: { table_cells: object[] }; children: object[] }[])[0]!;
    const printed = { text: "Sprocket", prov: [{ page_no: 1 }] };
    (other.texts as object[]).push({ label: "text", ...printed }, { label: "caption", ...printed });
    (other.groups as object[]).push({ label: "unspecified", children: [{ $ref: "#/texts/8" }, { $ref: "#/texts/9" }] });
    children.push({ $ref: "#/groups/1" });
    data.table_cells.push({ ...tableCell(2, 1, "Sprocket"), ref: { $ref: "#/groups/1" } });
    expect(renderDoclingDocument(JSON.stringify(other)).content.split("Sprocket")).toHaveLength(3);
  });

  it.each([["outside", 1], ["in no column of", 0]])("refuses a value %s the table instead of dropping it", (_name, columnSpan) => {
    const other = doclingDocument();
    (other.tables as { data: { table_cells: object[] } }[])[0]!.data.table_cells.push(tableCell(1, 3, "overdue", columnSpan));
    expect(() => renderDoclingDocument(JSON.stringify(other))).toThrow("a table value lies outside its table");
  });

  it("keeps a contents table and the numbers of a reference list", () => {
    const other = doclingDocument();
    (other.tables as { label: string }[])[0]!.label = "document_index";
    Object.assign((other.texts as object[])[2]!, { enumerated: true, marker: "[25]" });
    Object.assign((other.texts as object[])[3]!, { enumerated: false, marker: "(a)" });
    const { content } = renderDoclingDocument(JSON.stringify(other));
    expect(content).toBe(EXPECTED.replace("- North pier\n2. South pier", "- [25] North pier\n- (a) South pier"));
  });

  it("says when nothing on any page could be read", () => {
    const blank = { ...doclingDocument(), texts: [], groups: [], pictures: [], body: { self_ref: "#/body", label: "", children: [{ $ref: "#/tables/1" }] } };
    expect(renderDoclingDocument(JSON.stringify(blank)).hasText).toBe(false);
  });

  it("writes an item that is listed twice, or inside itself, only once", () => {
    const looped = doclingDocument();
    (looped.groups as { children: object[] }[])[0]!.children.push({ $ref: "#/groups/0" }, { $ref: "#/texts/1" });
    expect(renderDoclingDocument(JSON.stringify(looped)).content).toBe(EXPECTED);
  });

  it.each([["text that is not JSON", "{"], ["another kind of document", '{"schema_name":"Other"}'],
    ["a link to a missing item", JSON.stringify({ ...doclingDocument(), texts: [] })]])("refuses %s", (_name, json) => {
    expect(() => renderDoclingDocument(json)).toThrow("Docling's output could not be read");
  });
});
