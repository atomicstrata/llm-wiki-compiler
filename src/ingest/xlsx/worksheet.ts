/**
 * @file src/ingest/xlsx/worksheet.ts
 * @description Reads one worksheet into cells, each with its address, the text
 * a reader would see and the formula behind it.
 *
 * Nothing is calculated. A formula cell shows the result that was last saved;
 * when none was saved the cell says so, because a blank or a zero would read as
 * a value. Hidden rows and columns are left out and reported by number. A
 * visible cell that uses hidden ones still shows its own result and formula, as
 * it does in a spreadsheet app.
 *
 * A cell stored in the wrong place means the file is damaged and is refused:
 * guessing its address could show a value under the wrong heading, or show one
 * from a hidden row. The text kept is bounded, because a small file can repeat
 * one long text across a whole sheet.
 */

import { PackageRefusal } from "../zip-directory.js";
import { columnName, parseAddress, shiftFormula, type CellPosition } from "./cell-address.js";
import { formatNumber } from "./number-format.js";
import type { Workbook } from "./workbook.js";
import type { XmlAttributes, XmlHandlers } from "./xml.js";

/** Shown for a formula whose result the workbook does not hold. */
const NO_SAVED_RESULT = "[no saved result]";
/**
 * Prefixes Excel stores before newer function names and never shows. They are
 * removed from names only, so quoted text is matched first and kept.
 */
const TEXT_OR_PREFIX = /"(?:[^"]|"")*"|_xl(?:fn|ws|udf|pm)\./g;
/** Most cells with content read from one sheet. */
const MAX_CELLS = 5_000_000;
/** Most characters of cell text kept from one workbook. */
const MAX_WORKBOOK_TEXT = 50_000_000;
const LAST_ROW = 1_048_576;
const LAST_COLUMN = 16_384;

/** One cell with content. */
export interface SheetCell extends CellPosition { text: string }

/** A worksheet's visible content and what was left out. */
export interface Worksheet {
  cells: SheetCell[];
  /** Merged ranges such as `A1:C1`; the content is in the first cell. */
  merged: string[];
  /** Hidden rows and columns that hold content. */
  hiddenRows: Set<number>;
  hiddenColumns: Set<number>;
  hasFormulas: boolean;
}

/** A cell as the file stores it, before its text is worked out. */
interface StoredCell extends CellPosition {
  type: string;
  style: number;
  value: string;
  /** False when the file has no value element at all, or an empty one for a number. */
  hasValue: boolean;
  formula?: { text: string; attributes: XmlAttributes };
}

/** Collects a worksheet's cells from parser events. */
class WorksheetReader implements XmlHandlers {
  readonly merged: string[] = [];
  readonly stored: StoredCell[] = [];
  readonly hiddenRowNumbers = new Set<number>();
  /** For each column that starts a hidden range, the last column of the longest one. */
  private readonly hiddenUntil = new Map<number, number>();
  private row = 0;
  private column = 0;
  private readonly rowsSeen = new Set<number>();
  private columnsSeen = new Set<number>();
  private cell: StoredCell | undefined;
  private target: "value" | "formula" | undefined;
  private inPhonetic = false;

  open(name: string, attributes: XmlAttributes): void {
    if (this.cell) this.openInCell(name, attributes, this.cell);
    else if (name === "c") this.startCell(attributes);
    else if (name === "row") this.startRow(attributes);
    else if (name === "mergeCell" && attributes.ref) this.merged.push(attributes.ref);
    else if (name === "sheetFormatPr") refuseUnsizedDefaults(attributes);
    else if (name === "col" && isHidden(attributes)) this.hideColumns(Number(attributes.min), Number(attributes.max));
  }

  text(text: string): void {
    if (!this.cell || !this.target) return;
    if (this.target === "value") this.cell.value += text;
    else this.cell.formula!.text += text;
  }

  close(name: string): void {
    this.target = undefined;
    if (name === "rPh") this.inPhonetic = false;
    if (name !== "c" || !this.cell) return;
    // A cell that only carries a style is common and holds nothing.
    if (this.cell.hasValue || this.cell.formula) this.stored.push(this.cell);
    if (this.stored.length > MAX_CELLS) throw new PackageRefusal(`a sheet has over ${MAX_CELLS.toLocaleString("en-US")} cells`);
    this.cell = undefined;
  }

  private hideColumns(first: number, last: number): void {
    if (!(first >= 1 && last >= first)) throw new PackageRefusal("a hidden column range is not on the sheet");
    this.hiddenUntil.set(first, Math.max(last, this.hiddenUntil.get(first) ?? 0));
  }

  /** Every hidden column. One pass over the sheet's columns, however many ranges a file lists or overlaps. */
  hiddenColumns(): Set<number> {
    const hidden = new Set<number>();
    let until = 0;
    for (let column = 1; column <= LAST_COLUMN; column++) {
      until = Math.max(until, this.hiddenUntil.get(column) ?? 0);
      if (column <= until) hidden.add(column);
    }
    return hidden;
  }

  /** `r` is optional on rows and cells; without it, each follows the one before. */
  private startRow(attributes: XmlAttributes): void {
    this.row = Number(attributes.r ?? this.row + 1);
    this.column = 0;
    this.columnsSeen = new Set();
    if (!(this.row >= 1 && this.row <= LAST_ROW) || this.rowsSeen.has(this.row)) throw new PackageRefusal(`row ${attributes.r} is stored twice or is not on the sheet`);
    this.rowsSeen.add(this.row);
    if (isHidden(attributes)) this.hiddenRowNumbers.add(this.row);
  }

  private startCell(attributes: XmlAttributes): void {
    const address = attributes.r ?? `${columnName(this.column + 1)}${this.row}`;
    const position = parseAddress(address);
    if (!position) throw new PackageRefusal(`${address} is not a cell address`);
    if (position.row !== this.row) throw new PackageRefusal(`cell ${address} is stored in row ${this.row}`);
    if (this.columnsSeen.has(position.column)) throw new PackageRefusal(`cell ${address} is stored twice`);
    this.column = position.column;
    this.columnsSeen.add(position.column);
    this.cell = { ...position, type: attributes.t ?? "n", style: Number(attributes.s ?? 0), value: "", hasValue: false };
  }

  private openInCell(name: string, attributes: XmlAttributes, cell: StoredCell): void {
    if (name === "rPh") this.inPhonetic = true;
    if (name === "f") cell.formula = { text: "", attributes };
    const isValue = name === "v" || (name === "t" && !this.inPhonetic);
    cell.hasValue ||= isValue;
    this.target = name === "f" ? "formula" : isValue ? "value" : undefined;
  }
}

/**
 * Whether a row or column cannot be seen: given no size, or marked with
 * anything but false, so an unknown mark never shows it. A sheet that hides its unused rows (`zeroHeight`) needs no check here, because
 * that covers only rows the file does not write out, and those hold no cells.
 */
const isHidden = ({ hidden = "0", ht, width }: XmlAttributes): boolean => !["0", "false"].includes(hidden.trim()) || Number(ht) === 0 || Number(width) === 0;

/** A sheet whose rows or columns are invisible unless each gives a size is refused: this reader does not work out which those are. */
function refuseUnsizedDefaults({ defaultRowHeight, defaultColWidth }: XmlAttributes): void {
  if (Number(defaultRowHeight) === 0 || Number(defaultColWidth) === 0) throw new PackageRefusal("its rows or columns have no size by default");
}

/** Writes out formulas, including those stored once and shared by many cells. */
class Formulas {
  private readonly shared = new Map<string, { text: string; at: CellPosition }>();

  /** The formula as a reader would see it, or undefined when the cell has none. */
  textOf(cell: StoredCell): string | undefined {
    if (!cell.formula) return undefined;
    const { attributes } = cell.formula;
    if (attributes.t === "dataTable") return "{data table}";
    const text = attributes.t === "shared" ? this.sharedText(cell, cell.formula.text, attributes.si ?? "") : cell.formula.text;
    const shown = `=${text.replace(TEXT_OR_PREFIX, (found) => (found.startsWith('"') ? found : ""))}`;
    return attributes.t === "array" ? `{${shown}}` : shown;
  }

  private sharedText(cell: StoredCell, own: string, index: string): string {
    if (own) {
      this.shared.set(index, { text: own, at: cell });
      return own;
    }
    const first = this.shared.get(index);
    if (!first) return "[formula not found]";
    return shiftFormula(first.text, { row: cell.row - first.at.row, column: cell.column - first.at.column });
  }
}

/** The text of a stored value, without its formula. */
function valueText(cell: StoredCell, workbook: Workbook): string {
  if (cell.type === "s") return workbook.sharedStrings[Number(cell.value)] ?? "[missing text]";
  if (cell.type === "b") return cell.value === "1" || cell.value === "true" ? "TRUE" : "FALSE";
  if (cell.type !== "n") return cell.value;
  return formatNumber(cell.value, workbook.styleFormats[cell.style] ?? "General", workbook.uses1904);
}

/** A cell's full text: its value and, for a formula, the formula in brackets. Empty when it holds nothing. */
function cellText(cell: StoredCell, formula: string | undefined, workbook: Workbook): string {
  // An empty saved value is a real result only for a text formula, whose result can be "".
  const isSaved = cell.value !== "" || (cell.type === "str" && cell.hasValue);
  const value = isSaved && cell.value !== "" ? valueText(cell, workbook) : "";
  if (formula === undefined) return value;
  return `${isSaved ? value || '""' : NO_SAVED_RESULT} (${formula})`;
}

/** Counts the text kept from a workbook and stops before it fills memory. */
export class TextBudget {
  private used = 0;

  /** @throws {PackageRefusal} When the workbook's text passes {@link MAX_WORKBOOK_TEXT}. */
  add(text: string): void {
    this.used += text.length;
    if (this.used > MAX_WORKBOOK_TEXT) throw new PackageRefusal(`its text is over the limit of ${MAX_WORKBOOK_TEXT.toLocaleString("en-US")} characters`);
  }
}

/**
 * Read a worksheet part.
 * @throws {PackageRefusal} When the part is missing, damaged or over a limit.
 */
export async function readWorksheet(workbook: Workbook, part: string, budget: TextBudget): Promise<Worksheet> {
  const reader = new WorksheetReader();
  await workbook.readPart(part, { open: (n, a) => reader.open(n, a), text: (t) => reader.text(t), close: (n) => reader.close(n) });
  const sheet: Worksheet = { cells: [], merged: reader.merged, hiddenRows: new Set(), hiddenColumns: new Set(), hasFormulas: false };
  reader.merged.forEach((range) => budget.add(range));
  const formulas = new Formulas();
  const hiddenColumns = reader.hiddenColumns();
  for (const cell of reader.stored) {
    const formula = formulas.textOf(cell);
    const text = cellText(cell, formula, workbook);
    budget.add(text);
    if (text.trim() === "") continue;
    const isRowHidden = reader.hiddenRowNumbers.has(cell.row);
    const isColumnHidden = hiddenColumns.has(cell.column);
    if (isRowHidden) sheet.hiddenRows.add(cell.row);
    if (isColumnHidden) sheet.hiddenColumns.add(cell.column);
    if (isRowHidden || isColumnHidden) continue;
    sheet.hasFormulas ||= formula !== undefined;
    sheet.cells.push({ row: cell.row, column: cell.column, text });
  }
  return sheet;
}
