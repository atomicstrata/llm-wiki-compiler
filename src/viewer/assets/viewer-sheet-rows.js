/**
 * Which sheet and rows of a spreadsheet a cited line range came from.
 *
 * Ingest writes `## Sheet: Costs` above each sheet, and starts every line of
 * cells with the row number (`| 12 | ...`) or, for a widely scattered sheet, the
 * cell address (`- B12: ...`). A cell's own text never starts a line, so it
 * cannot be mistaken for either.
 */

import { frontmatterEnd } from "./viewer-pdf-pages.js";

const SHEET_HEADING = "## Sheet: ";
const ROW_START = /^(?:\| (\d+) \||- [A-Z]+(\d+): )/;
/** Ingest records this for a workbook it read itself. */
const SPREADSHEET = "format: xlsx";

/** The sheet a heading names; undefined when the text ends there, because ingest may have cut the name short. */
function sheetNamed(lines, index) {
  const isLast = !lines[index + 1] && !lines[index + 2];
  return isLast ? undefined : lines[index].slice(SHEET_HEADING.length).replaceAll("\\|", "|");
}

/** The sheet that line `index` is on; undefined above the first sheet. */
function sheetAt(lines, index, bodyFrom) {
  while (index >= bodyFrom && !lines[index].startsWith(SHEET_HEADING)) index--;
  return index < bodyFrom ? undefined : sheetNamed(lines, index);
}

/** The row a line holds, if any. */
function rowOf(line) {
  const match = ROW_START.exec(line);
  return match ? Number(match[1] ?? match[2]) : undefined;
}

/**
 * Find the sheets, and the rows on each, of lines `start` to `end` (1-based) of a saved source.
 *
 * @param {string[]} lines - Every line of the saved source, with its frontmatter.
 * @returns {{ sheet: string, first?: number, last?: number }[] | undefined} In file order; no rows when none is cited.
 */
export function sheetRowsOf(lines, start, end) {
  const bodyFrom = frontmatterEnd(lines) + 1;
  if (start <= bodyFrom || !lines.slice(0, bodyFrom).includes(SPREADSHEET)) return undefined;
  const places = [];
  for (let index = start - 1; index < Math.min(end, lines.length); index++) {
    const line = lines[index];
    if (line === "") continue;
    if (places.length === 0 || line.startsWith(SHEET_HEADING)) places.push({ sheet: sheetAt(lines, index, bodyFrom) });
    const place = places.at(-1);
    // Rows are written in ascending order.
    place.last = rowOf(line) ?? place.last;
    place.first ??= place.last;
  }
  // The lines above the first sheet describe the whole workbook, and a name that was cut short is not shown.
  return places.length === 0 || places.some(({ sheet }) => sheet === undefined) ? undefined : places;
}
