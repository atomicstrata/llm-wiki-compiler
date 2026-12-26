/**
 * @file test/fixtures/docling-document.ts
 * @description A small Docling JSON document with the parts its command line
 * really writes: a page header, a heading, a list, a two-page table, a table on a
 * scanned page, a formula and a picture with its caption.
 */

const at = (page: number) => [{ page_no: page }];
const ref = (path: string) => ({ $ref: path });

/** One text item on a page. */
function text(index: number, label: string, page: number, value: string, more: object = {}): object {
  return { self_ref: `#/texts/${index}`, label, content_layer: "body", children: [], prov: at(page), text: value, orig: value, ...more };
}

/** One cell, over `columnSpan` columns. */
export function tableCell(row: number, column: number, value: string, columnSpan = 1): object {
  return { text: value, start_row_offset_idx: row, end_row_offset_idx: row + 1, start_col_offset_idx: column, end_col_offset_idx: column + columnSpan };
}

/** A table with one cell for each value of `rows`. */
function table(index: number, page: number, rows: string[][], children: object[] = []): object {
  const table_cells = rows.flatMap((row, r) => row.map((value, c) => tableCell(r, c, value)));
  return { self_ref: `#/tables/${index}`, label: "table", content_layer: "body", children, prov: at(page), data: { table_cells, num_rows: rows.length, num_cols: rows[0]?.length ?? 0 } };
}

/** The document the tests render. */
export function doclingDocument(): Record<string, unknown> {
  return {
    schema_name: "DoclingDocument",
    version: "1.13.0",
    pages: { "1": {}, "2": {}, "3": {} },
    body: {
      self_ref: "#/body", label: "unspecified", content_layer: "body", prov: [],
      children: ["#/texts/0", "#/texts/1", "#/groups/0", "#/tables/0", "#/pictures/0", "#/texts/7", "#/tables/1"].map(ref),
    },
    groups: [{ self_ref: "#/groups/0", label: "list", content_layer: "body", prov: [], children: [ref("#/texts/2"), ref("#/texts/3")] }],
    texts: [
      text(0, "page_header", 1, "CONFIDENTIAL DRAFT", { content_layer: "furniture" }),
      text(1, "section_header", 1, "Pier repairs", { level: 1 }),
      text(2, "list_item", 1, "North pier", { enumerated: false, marker: "•" }),
      text(3, "list_item", 1, "South pier", { enumerated: true, marker: "2." }),
      text(4, "caption", 1, "Table 1. Costs by year"),
      text(5, "footnote", 1, "In thousands."),
      text(6, "caption", 2, "Figure 1. The north pier"),
      text(7, "formula", 2, "", { orig: "c = a + b" }),
    ],
    tables: [
      table(0, 1, [["Item", "2025", "2026"], ["Piles | steel", "120", "95"], ["Deck\nboards", "", "40"]], [ref("#/texts/4"), ref("#/texts/5")]),
      table(1, 3, []),
    ],
    pictures: [{ self_ref: "#/pictures/0", label: "picture", content_layer: "body", prov: at(2), children: [ref("#/texts/6")] }],
  };
}
