/**
 * @file src/ingest/xlsx/render.ts
 * @description Writes a workbook's sheets as Markdown in which every cell can
 * be traced back to its address: the header row holds the column letters and
 * each line starts with its row number. A sheet with a few cells scattered over
 * a huge area is written as a list instead, so the output stays in proportion
 * to its content. Whatever was left out is stated where a reader will see it.
 */

import { columnName } from "./cell-address.js";
import type { SheetCell, Worksheet } from "./worksheet.js";

/** A table may hold this many times more places than cells before a list is used. */
const MAX_EMPTY_FACTOR = 20;
/** Most empty places written in all of a workbook's tables; a table that needs more becomes a list. */
const MAX_EMPTY_PLACES = 1_000_000;

/** A named, visible worksheet. */
export interface NamedWorksheet { name: string; sheet: Worksheet }

/** Keep a text on one line and inside its column. */
const escaped = (text: string): string => text.replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, "<br>");
const inCell = (text: string): string => escaped(text.trim());

const ascending = (values: Iterable<number>): number[] => [...new Set(values)].sort((a, b) => a - b);

/** `sheet` or `sheets`; only the first word changes, so `sheet with comments` works too. */
export const plural = (name: string, count: number): string => (count === 1 ? name : name.replace(/^\S+/, "$&s"));

/** `[4, 7, 8, 9]` → `4, 7-9`. */
function ranges(values: Iterable<number>, name: (value: number) => string): string {
  const runs: [number, number][] = [];
  for (const value of ascending(values)) {
    const last = runs.at(-1);
    if (last && last[1] === value - 1) last[1] = value;
    else runs.push([value, value]);
  }
  return runs.map(([first, last]) => (first === last ? name(first) : `${name(first)}-${name(last)}`)).join(", ");
}

/** One line per row under a header of column letters. */
function table(rows: Map<number, SheetCell[]>, columns: number[]): string[] {
  const line = (label: string, texts: string[]): string => `| ${[label, ...texts].join(" | ")} |`;
  const body = ascending(rows.keys()).map((row) => {
    const byColumn = new Map(rows.get(row)!.map((cell) => [cell.column, inCell(cell.text)]));
    return line(String(row), columns.map((column) => byColumn.get(column) ?? ""));
  });
  return [line("Row", columns.map(columnName)), line("---", columns.map(() => "---")), ...body];
}

/** One line per cell, in row order. */
function list(rows: Map<number, SheetCell[]>): string[] {
  const inOrder = ascending(rows.keys()).flatMap((row) => [...rows.get(row)!].sort((a, b) => a.column - b.column));
  return inOrder.map((cell) => `- ${columnName(cell.column)}${cell.row}: ${inCell(cell.text)}`);
}

/** The visible cells as a table, or as a list when a table would be nearly all gaps or need more than `emptyPlaces`. */
function content(cells: SheetCell[], emptyPlaces: number): { lines: string[]; empty: number } {
  if (cells.length === 0) return { lines: ["This sheet has no visible content."], empty: 0 };
  const rows = new Map<number, SheetCell[]>();
  for (const cell of cells) {
    const row = rows.get(cell.row);
    if (row) row.push(cell);
    else rows.set(cell.row, [cell]);
  }
  const columns = ascending(cells.map((cell) => cell.column));
  const places = rows.size * columns.length;
  const empty = places - cells.length;
  return places > cells.length * MAX_EMPTY_FACTOR || empty > emptyPlaces ? { lines: list(rows), empty: 0 } : { lines: table(rows, columns), empty };
}

/** What was left out of one sheet, or undefined. */
export function hiddenPlaces({ hiddenRows, hiddenColumns }: Worksheet): string | undefined {
  const places = [
    ...(hiddenRows.size > 0 ? [`${plural("row", hiddenRows.size)} ${ranges(hiddenRows, String)}`] : []),
    ...(hiddenColumns.size > 0 ? [`${plural("column", hiddenColumns.size)} ${ranges(hiddenColumns, columnName)}`] : []),
  ];
  return places.length > 0 ? places.join(" and ") : undefined;
}

/** Each sheet under its own heading. */
export function renderSheets(sheets: NamedWorksheet[]): string[] {
  let emptyPlaces = MAX_EMPTY_PLACES;
  return sheets.map(({ name, sheet }) => {
    const { lines, empty } = content(sheet.cells, emptyPlaces);
    emptyPlaces -= empty;
    // Outer spaces are kept: they can be all that tells two sheets apart.
    return [`## Sheet: ${escaped(name)}`, ...sheetNotes(sheet), lines.join("\n")].join("\n\n");
  });
}

/** What a reader must know about one sheet before its cells. */
function sheetNotes(sheet: Worksheet): string[] {
  const hidden = hiddenPlaces(sheet);
  return [
    ...(sheet.merged.length > 0 ? [`Merged cells, with the content in the first cell of each: ${sheet.merged.join(", ")}.`] : []),
    ...(hidden ? [`Left out because they are hidden: ${hidden}.`] : []),
  ];
}
