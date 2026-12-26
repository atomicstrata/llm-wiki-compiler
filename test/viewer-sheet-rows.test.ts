/**
 * @file test/viewer-sheet-rows.test.ts
 * @description A cited line range of a spreadsheet is traced to its sheet and
 * rows. The workbooks are read through ingest, so a change in how sheets are
 * written is noticed here.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ingestSource, ingestTextSource } from "../src/commands/ingest.js";
// @ts-expect-error -- viewer scripts are plain JavaScript without type declarations.
import { sheetRowsOf } from "../src/viewer/assets/viewer-sheet-rows.js";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";
import { numberCell, textCell, workbookBytes } from "./fixtures/workbook.js";

const roots = managedTempRoots();
afterEach(() => roots.cleanup());

const row = (number: number, cells: string): string => `<row r="${number}">${cells}</row>`;
const SHEETS = [
  { name: "Costs | 2026", rows: row(2, textCell("B2", "Item")) + row(3, textCell("B3", "Steel")) + row(12, textCell("B12", "## Sheet: Fake") + numberCell("C12", 7)) },
  { name: "Far", rows: row(1, textCell("A1", "Corner")) + Array.from({ length: 60 }, (_, i) => row(100 + i, `<c r="${String.fromCharCode(65 + (i % 26))}${100 + i}"><v>${i}</v></c>`)).join("") },
];

/** The lines ingest saves for a workbook. */
async function savedLines(name = "budget.xlsx", sheets = SHEETS): Promise<string[]> {
  const root = await roots.create("sheet-rows");
  await writeFile(path.join(root, name), workbookBytes({ sheets }));
  const { filename } = await ingestSource(root, path.join(root, name));
  return (await readFile(path.join(root, "sources", filename), "utf-8")).split("\n");
}

/** Cite from the line containing `from` to the one containing `to`. */
function cite(lines: string[], from: string, to = from): unknown {
  const [start, end] = [from, to].map((text) => lines.findIndex((line) => line.includes(text)) + 1);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(0);
  return sheetRowsOf(lines, start, end);
}

describe("the sheet and rows of cited lines", () => {
  it("are right in a table and in a list, whatever a cell says", async () => {
    const lines = await savedLines();
    const costs = "Costs | 2026";
    expect(cite(lines, "Steel")).toEqual([{ sheet: costs, first: 3, last: 3 }]);
    expect(cite(lines, "| Row |", "Fake")).toEqual([{ sheet: costs, first: 2, last: 12 }]);
    expect(cite(lines, "Fake")).toEqual([{ sheet: costs, first: 12, last: 12 }]);
    expect(cite(lines, "- B101:", "- D103:")).toEqual([{ sheet: "Far", first: 101, last: 103 }]);
  });

  it("name the sheet alone when no row is cited, and every sheet a range touches", async () => {
    const lines = await savedLines("Budget.XLSM");
    expect(cite(lines, "| Row |")).toEqual([{ sheet: "Costs | 2026" }]);
    expect(cite(lines, "Fake", "Corner")).toEqual([{ sheet: "Costs | 2026", first: 12, last: 12 }, { sheet: "Far", first: 1, last: 1 }]);
    const blankBeforeFar = lines.indexOf("## Sheet: Far");
    expect(sheetRowsOf(lines, blankBeforeFar, blankBeforeFar + 1)).toEqual([{ sheet: "Far" }]);
  });

  it("keep the row numbers of a source that was cut off, but not a name cut in the middle", async () => {
    const whole = (await savedLines()).join("\n");
    const body = whole.slice(whole.indexOf("## Sheet: Costs"));
    process.env.LLMWIKI_MAX_SOURCE_CHARS = String(body.indexOf("## Sheet: Far") + "## Sheet: F".length);
    let lines: string[];
    try { lines = await savedLines(); } finally { delete process.env.LLMWIKI_MAX_SOURCE_CHARS; }
    expect(lines).toContain("truncated: true");
    expect(cite(lines, "Steel")).toEqual([{ sheet: "Costs | 2026", first: 3, last: 3 }]);
    const cut = lines.indexOf("## Sheet: F") + 1;
    expect(cut).toBeGreaterThan(0);
    expect(sheetRowsOf(lines, cut, cut)).toBeUndefined();
  });

  it("tell apart two sheets whose names differ only by a space", async () => {
    const named = (name: string, text: string) => ({ name, rows: row(3, textCell("A3", text)) });
    const lines = await savedLines("spaces.xlsx", [named("Costs", "Steel"), named(" Costs ", "Wood")]);
    expect(cite(lines, "Wood")).toEqual([{ sheet: " Costs ", first: 3, last: 3 }]);
  });

  it("are not claimed for text that only looks like a spreadsheet", async () => {
    const root = await roots.create("sheet-rows-text");
    await ingestTextSource(root, { title: "Notes", source: "notes.xlsx", text: "## Sheet: Costs\n| 3 | Steel |\n" });
    const lines = (await readFile(path.join(root, "sources/notes.md"), "utf-8")).split("\n");
    expect(cite(lines, "Steel")).toBeUndefined();
  });

  it("are not claimed before the first sheet or for a missing line", async () => {
    const lines = await savedLines();
    const first = lines.findIndex((line) => line.startsWith("## Sheet:")) + 1;
    expect(sheetRowsOf(lines, 1, first + 5)).toBeUndefined();
    expect(sheetRowsOf(lines, lines.length, lines.length + 5)).toBeUndefined();
  });
});
