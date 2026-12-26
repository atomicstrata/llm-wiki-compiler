/**
 * @file src/ingest/xlsx.ts
 * @description Local spreadsheet ingestion (.xlsx and .xlsm).
 *
 * Reads the workbook directly, with no converter, network access, macro or
 * calculation. Each visible sheet becomes a table that keeps cell addresses,
 * formatted values and formulas. Hidden sheets, rows and columns are left out,
 * since whoever shared the file may not know they are there; they and any
 * charts, images or comments are named in the saved source and in a warning, so
 * an omission is never silent.
 */

import { realpath } from "node:fs/promises";
import { readCappedNoFollowBuffer } from "../utils/confined-read.js";
import * as output from "../utils/output.js";
import { titleFromFilename, type IngestedSource } from "./shared.js";
import { hiddenPlaces, plural, renderSheets, type NamedWorksheet } from "./xlsx/render.js";
import { openWorkbook, type Workbook } from "./xlsx/workbook.js";
import { readWorksheet, TextBudget } from "./xlsx/worksheet.js";
import { PackageRefusal } from "./zip-directory.js";

/** Largest workbook file read into memory. */
const MAX_WORKBOOK_BYTES = 100 * 1024 * 1024;
/** First bytes of the older Office container, used by .xls files and by password-protected workbooks. */
const OLD_OFFICE_SIGNATURE = "d0cf11e0a1b11ae1";

/** Read the file, refusing one that is not a regular file, is too large, or is not the format its name says. */
async function readWorkbookBytes(filePath: string): Promise<Uint8Array> {
  // Resolved first, because the file may be given through a link.
  const read = await readCappedNoFollowBuffer(await realpath(filePath), MAX_WORKBOOK_BYTES);
  if (read.kind !== "ok") throw new PackageRefusal(`it must be a readable regular file of at most ${MAX_WORKBOOK_BYTES / 1024 / 1024} MiB`);
  const bytes = read.body;
  if (bytes.subarray(0, OLD_OFFICE_SIGNATURE.length / 2).toString("hex") === OLD_OFFICE_SIGNATURE) {
    throw new PackageRefusal("it is password-protected or in the older .xls format; save it as an .xlsx without a password");
  }
  return bytes;
}

const quoted = (names: string[]): string => names.map((name) => `"${name}"`).join(", ");

/** Everything in the workbook that the saved source does not contain, in plain words. */
function leftOut(workbook: Workbook, sheets: NamedWorksheet[]): string[] {
  const hiddenSheets = workbook.sheets.filter(({ hidden }) => hidden).map(({ name }) => name);
  const cellless = workbook.sheets.filter(({ hidden, part }) => !hidden && part === undefined).map(({ name }) => name);
  return [
    ...(hiddenSheets.length > 0 ? [`hidden ${plural("sheet", hiddenSheets.length)} ${quoted(hiddenSheets)}`] : []),
    ...(cellless.length > 0 ? [`${plural("sheet", cellless.length)} without cells ${quoted(cellless)}`] : []),
    ...sheets.flatMap(({ name, sheet }) => {
      const places = hiddenPlaces(sheet);
      return places ? [`hidden ${places} of "${name}"`] : [];
    }),
    ...[...workbook.unread].map(([label, count]) => `${count} ${plural(label, count)}`),
  ];
}

/** The opening lines: what the reader must know before trusting a value. */
function preface(workbook: Workbook, sheets: NamedWorksheet[], omitted: string[]): string[] {
  const hasFormulas = sheets.some(({ sheet }) => sheet.hasFormulas);
  const stale = workbook.recalculatesOnOpen ? " This workbook asks to be recalculated when opened, so they may be out of date." : "";
  return [
    ...(hasFormulas ? [`Formulas are shown in brackets after the result last saved in the workbook. Nothing was recalculated.${stale}`] : []),
    ...(omitted.length > 0 ? [`Not included: ${omitted.join("; ")}.`] : []),
  ];
}

/** Convert workbook bytes to Markdown. */
async function convert(bytes: Uint8Array): Promise<{ content: string; omitted: string[] }> {
  const workbook = await openWorkbook(bytes);
  const sheets: NamedWorksheet[] = [];
  const budget = new TextBudget();
  for (const { name, hidden, part } of workbook.sheets) {
    if (!hidden && part !== undefined) sheets.push({ name, sheet: await readWorksheet(workbook, part, budget) });
  }
  const omitted = leftOut(workbook, sheets);
  if (sheets.every(({ sheet }) => sheet.cells.length === 0)) {
    throw new PackageRefusal(`it has no visible cells with content${omitted.length > 0 ? ` (not included: ${omitted.join("; ")})` : ""}`);
  }
  return { content: [...preface(workbook, sheets, omitted), ...renderSheets(sheets)].join("\n\n"), omitted };
}

/**
 * Ingest a local workbook as Markdown, titled from its filename.
 * @param filePath - Path to an .xlsx or .xlsm file.
 * @throws When the file cannot be read, is damaged or protected, or has nothing visible in it. Nothing is saved.
 */
export async function ingestSpreadsheet(filePath: string): Promise<IngestedSource> {
  try {
    const { content, omitted } = await convert(await readWorkbookBytes(filePath));
    if (omitted.length > 0) output.status("!", output.warn(`Not included from the spreadsheet: ${omitted.join("; ")}.`));
    return { title: titleFromFilename(filePath), content, format: "xlsx" };
  } catch (error) {
    if (error instanceof PackageRefusal) throw new Error(`Cannot read spreadsheet "${filePath}": ${error.message}.`, { cause: error });
    throw error;
  }
}
