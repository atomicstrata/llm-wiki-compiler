/**
 * @file test/fixtures/workbook.ts
 * @description Builds small .xlsx files from worksheet XML, so a test states
 * exactly what the file stores (including cases common writers never produce)
 * and needs no spreadsheet library.
 */

import { zip, type ZipEntry } from "./zip-writer.js";

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELATIONSHIPS = "http://schemas.openxmlformats.org/package/2006/relationships";

/** One sheet: `rows` is the XML inside `<sheetData>`; the others go before and after it. */
export interface SheetSpec { name: string; rows?: string; before?: string; after?: string; state?: string; isChart?: boolean; isUnlinked?: boolean; /** The relationship target, when it is not this sheet's own part. */ target?: string; /** The relationship id, when it is not this sheet's own. */ link?: string; /** Point this part's ZIP entry at the data of another. */ aliasOf?: string }

/** A workbook to build. */
export interface WorkbookSpec {
  sheets: SheetSpec[];
  /** Raw `<si>` contents, in index order. */
  sharedStrings?: string[];
  /** Number formats by style index: a built-in id or a custom code. */
  formats?: (number | string)[];
  /** XML placed in the workbook part, such as `<calcPr fullCalcOnLoad="1"/>`. */
  settings?: string;
  extraParts?: ZipEntry[];
}

const escapeXml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const relationship = (id: string, type: string, target: string): string => `<Relationship Id="${id}" Type="${RELATIONSHIPS}/${type}" Target="${target}"/>`;
const relationships = (items: string[]): string => `<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">${items.join("")}</Relationships>`;

/** A styles part whose cell style N uses the Nth format. */
function stylesXml(formats: (number | string)[]): string {
  const id = (format: number | string, index: number): number => (typeof format === "number" ? format : 164 + index);
  const custom = formats.map((format, i) => (typeof format === "string" ? `<numFmt numFmtId="${id(format, i)}" formatCode="${escapeXml(format)}"/>` : "")).join("");
  const styles = formats.map((format, i) => `<xf numFmtId="${id(format, i)}"/>`).join("");
  return `<styleSheet xmlns="${MAIN}"><numFmts>${custom}</numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs>${styles}</cellXfs></styleSheet>`;
}

/** The worksheet parts, one per sheet that has cells. */
function sheetEntries(sheets: SheetSpec[]): ZipEntry[] {
  return sheets.flatMap(({ rows = "", before = "", after = "", isChart, aliasOf }, i) =>
    isChart ? [] : [{ name: `xl/worksheets/sheet${i + 1}.xml`, deflate: true, aliasOf, data: `<worksheet xmlns="${MAIN}">${before}<sheetData>${rows}</sheetData>${after}</worksheet>` }]);
}

/** The bytes of the workbook `spec` describes. */
export function workbookBytes(spec: WorkbookSpec): Buffer {
  const { sheets, sharedStrings = [], formats = [0], settings = "", extraParts = [] } = spec;
  const list = sheets.map(({ name, state }, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="s${i + 1}"${state ? ` state="${state}"` : ""}/>`).join("");
  const links = sheets.map(({ isChart, isUnlinked, target, link }, i) => {
    if (isUnlinked) return "";
    const id = link ?? `s${i + 1}`;
    return isChart ? relationship(id, "chartsheet", target ?? `chartsheets/sheet${i + 1}.xml`) : relationship(id, "worksheet", target ?? `worksheets/sheet${i + 1}.xml`);
  });
  return zip([
    { name: "_rels/.rels", data: relationships([relationship("r1", "officeDocument", "xl/workbook.xml")]) },
    { name: "xl/workbook.xml", data: `<workbook xmlns="${MAIN}" xmlns:r="${RELATIONSHIPS}">${settings}<sheets>${list}</sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: relationships([...links, relationship("t", "sharedStrings", "sharedStrings.xml"), relationship("y", "styles", "/xl/styles.xml")]) },
    { name: "xl/sharedStrings.xml", data: `<sst xmlns="${MAIN}">${sharedStrings.map((text) => `<si>${text}</si>`).join("")}</sst>` },
    { name: "xl/styles.xml", data: stylesXml(formats) },
    ...sheetEntries(sheets),
    ...extraParts,
  ]);
}

/** An inline text cell. */
export const textCell = (address: string, text: string): string => `<c r="${address}" t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`;
/** A number cell, optionally with a style index. */
export const numberCell = (address: string, value: number | string, style = 0): string => `<c r="${address}" s="${style}"><v>${value}</v></c>`;
