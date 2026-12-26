/**
 * @file src/ingest/xlsx/cell-address.ts
 * @description Cell addresses (`C12`) and formulas that depend on them.
 *
 * Excel stores a formula filled down a column once, on its first cell; the
 * others only point at it. {@link shiftFormula} writes out what each of those
 * cells really computes, moving relative references and leaving `$` ones.
 */

/** Largest row and column a worksheet can have. */
const MAX_ROW = 1_048_576;
const MAX_COLUMN = 16_384;
const LETTERS = 26;
const CODE_BEFORE_A = 64;

/** A 1-based position on a sheet. */
export interface CellPosition { row: number; column: number }

/** `3` → `C`. */
export function columnName(column: number): string {
  let name = "";
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / LETTERS)) {
    name = String.fromCharCode(CODE_BEFORE_A + 1 + ((rest - 1) % LETTERS)) + name;
  }
  return name;
}

/** `C` or `c` → `3`. */
function columnNumber(name: string): number {
  return [...name.toUpperCase()].reduce((sum, letter) => sum * LETTERS + letter.charCodeAt(0) - CODE_BEFORE_A, 0);
}

/** `C12` → its position, or undefined when it is not a cell on a worksheet. */
export function parseAddress(address: string): CellPosition | undefined {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(address);
  if (!match) return undefined;
  const position = { row: Number(match[2]), column: columnNumber(match[1]!) };
  return position.row <= MAX_ROW && position.column <= MAX_COLUMN ? position : undefined;
}

/** Move one column or row number unless it is pinned by `$`; undefined when it leaves the sheet. */
function move(value: number, pinned: string, by: number, max: number): number | undefined {
  const moved = pinned ? value : value + by;
  return moved >= 1 && moved <= max ? moved : undefined;
}

const NOT_AFTER_NAME = "(?<![\\p{L}\\p{N}_.\\\\])";
const NOT_BEFORE_NAME = "(?![\\p{L}\\p{N}_.(!])";
/** Text, quoted names, bracketed names and sheet prefixes such as `Q1:Q2!` (skipped whole), then cells, whole columns and whole rows. */
const REFERENCE = new RegExp(
  `"(?:[^"]|"")*"|'(?:[^']|'')*'|\\[[^\\]]*\\]` +
  `|${NOT_AFTER_NAME}[\\p{L}\\p{N}_.]+(?::[\\p{L}\\p{N}_.]+)?!` +
  `|${NOT_AFTER_NAME}(?<cPin>\\$?)(?<c>[A-Za-z]{1,3})(?<rPin>\\$?)(?<r>[1-9]\\d{0,6})${NOT_BEFORE_NAME}` +
  `|${NOT_AFTER_NAME}(?<aPin>\\$?)(?<a>[A-Za-z]{1,3}):(?<bPin>\\$?)(?<b>[A-Za-z]{1,3})${NOT_BEFORE_NAME}` +
  `|${NOT_AFTER_NAME}(?<xPin>\\$?)(?<x>\\d{1,7}):(?<yPin>\\$?)(?<y>\\d{1,7})${NOT_BEFORE_NAME}`,
  "gu",
);

/**
 * The formula a cell computes when it shares `formula` with the cell `by` away.
 * A reference pushed off the sheet becomes `#REF!`, as in Excel.
 */
export function shiftFormula(formula: string, by: CellPosition): string {
  const column = (name: string, pin: string): string | undefined => {
    const moved = move(columnNumber(name), pin, by.column, MAX_COLUMN);
    return moved === undefined ? undefined : `${pin}${columnName(moved)}`;
  };
  const row = (text: string, pin: string): string | undefined => {
    const moved = move(Number(text), pin, by.row, MAX_ROW);
    return moved === undefined ? undefined : `${pin}${moved}`;
  };
  return formula.replace(REFERENCE, (whole: string, ...rest: unknown[]) => {
    const g = rest.at(-1) as Record<string, string | undefined>;
    // `ZIP1` looks like a cell but lies past the last column, so it is a name and stays.
    const isOnSheet = [g.c, g.a, g.b].every((name) => name === undefined || columnNumber(name) <= MAX_COLUMN) && [g.r, g.x, g.y].every((text) => text === undefined || Number(text) <= MAX_ROW);
    if (!isOnSheet) return whole;
    if (g.c !== undefined) return joined("", column(g.c, g.cPin!), row(g.r!, g.rPin!));
    if (g.a !== undefined) return joined(":", column(g.a, g.aPin!), column(g.b!, g.bPin!));
    if (g.x !== undefined) return joined(":", row(g.x, g.xPin!), row(g.y!, g.yPin!));
    return whole;
  });
}

/** The two halves of a reference, or `#REF!` when either left the sheet. */
function joined(separator: string, first: string | undefined, second: string | undefined): string {
  return first === undefined || second === undefined ? "#REF!" : `${first}${separator}${second}`;
}
