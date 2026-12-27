/**
 * @file test/ingest-xlsx.test.ts
 * @description What `ingest` saves for a spreadsheet: addresses, formatted
 * values, formulas and statements about anything left out. Every case goes
 * through the real `ingestSource` and reads the saved file.
 */

import { mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { ingestSource } from "../src/commands/ingest.js";
import { withQuiet } from "../src/utils/output.js";
import { columnName } from "../src/ingest/xlsx/cell-address.js";
import { numberCell, textCell, workbookBytes, type WorkbookSpec } from "./fixtures/workbook.js";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "llmwiki-xlsx-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** Write `bytes` as a file and ingest it. */
async function ingestBytes(bytes: Uint8Array, name = "q3_budget.xlsx") {
  const file = path.join(root, name);
  await writeFile(file, bytes);
  return withQuiet(() => ingestSource(root, file));
}

/** The saved source text for a workbook. */
async function saved(spec: WorkbookSpec): Promise<string> {
  const { filename } = await ingestBytes(workbookBytes(spec));
  return readFile(path.join(root, "sources", filename), "utf8");
}

/** The saved text of one sheet holding `rows`. */
const savedRows = (rows: string, rest: Partial<WorkbookSpec> = {}): Promise<string> => saved({ sheets: [{ name: "Data", rows }], ...rest });
const formula = (address: string, text: string, value = "", attributes = ""): string => `<c r="${address}"><f${attributes}>${text}</f>${value}</c>`;

describe("ingesting a spreadsheet", () => {
  it("keeps sheet names, cell addresses, formats, formulas and saved results", async () => {
    const text = await saved({
      formats: [0, '"$"#,##0', "0.0%"],
      sharedStrings: ["<t>Item</t>", "<r><t>Total </t></r><r><t>cost</t></r><rPh><t>guide</t></rPh>"],
      sheets: [
        { name: "Budget", rows: `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="4">${textCell("A4", "Staff")}${numberCell("B4", 13990.4, 1)}<c r="C4" s="2"><f>B4/B9</f><v>0.253</v></c></row>` },
        { name: "Notes", rows: `<row r="2">${textCell("B2", "a | b\nc")}</row>` },
      ],
    });
    expect(text).toContain('title: q3 budget');
    expect(text).toContain("## Sheet: Budget\n\n| Row | A | B | C |\n| --- | --- | --- | --- |\n| 1 | Item |  | Total cost |\n| 4 | Staff | $13,990 [13990.4] | 25.3% (=B4/B9) |");
    expect(text).toContain("## Sheet: Notes\n\n| Row | B |\n| --- | --- |\n| 2 | a \\| b<br>c |");
    expect(text).toContain("Nothing was recalculated.");
  });

  it("keeps every digit of a long number, also as a formula's saved result", async () => {
    const text = await savedRows(`<row r="1">${numberCell("A1", "12345678901234567890")}${formula("B1", "A1", "<v>1234567890123456</v>")}${numberCell("C1", "1234567890123456", 1)}${formula("D1", "0.1+0.2", "<v>0.30000000000000004</v>")}</row>`, { formats: [0, 1] });
    expect(text).toContain("| 1 | 12345678901234567890 | 1234567890123456 (=A1) | 1234567890123460 [1234567890123456] | 0.3 [0.30000000000000004] (=0.1+0.2) |");
  });

  it("keeps the minus sign of a saved result whose format hides it", async () => {
    const text = await savedRows(`<row r="1"><c r="A1" s="1"><f>B1-C1</f><v>-5</v></c></row>`, { formats: [0, "0;0"] });
    expect(text).toContain("| 1 | 5 [-5] (=B1-C1) |");
  });

  it("says when a formula has no saved result instead of showing a blank or a zero", async () => {
    const text = await savedRows(`<row r="1">${formula("A1", "B2+B3")}${formula("B1", "B2+B3", "<v/>")}${formula("C1", "B2-B2", "<v>0</v>")}<c r="D1" t="str"><f>IF(A1,"","")</f><v></v></c><c r="E1" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="F1" t="str"><f>"_xlfn.a"</f></c></row>`);
    expect(text).toContain('| 1 | [no saved result] (=B2+B3) | [no saved result] (=B2+B3) | 0 (=B2-B2) | "" (=IF(A1,"","")) | #DIV/0! (=1/0) | [no saved result] (="_xlfn.a") |');
  });

  it("writes out a formula that cells share, and marks array formulas", async () => {
    const text = await savedRows(
      `<row r="2">${formula("C2", "A2*$B$1", "<v>1</v>", ' t="shared" ref="C2:C4" si="0"')}</row><row r="4">${formula("C4", "", "<v>3</v>", ' t="shared" si="0"')}</row>` +
      `<row r="5">${formula("C5", "_xlfn.SEQUENCE(2)", "<v>1</v>", ' t="array" ref="C5:C6"')}</row>`);
    expect(text).toContain("| 2 | 1 (=A2*$B$1) |\n| 4 | 3 (=A4*$B$1) |\n| 5 | 1 ({=SEQUENCE(2)}) |");
  });

  it("warns that saved results may be old when the workbook asks to be recalculated", async () => {
    const text = await savedRows(`<row r="1">${formula("A1", "1+1", "<v>3</v>")}</row>`, { settings: '<calcPr fullCalcOnLoad="1"/>' });
    expect(text).toContain("may be out of date");
  });

  it("reads other value types, the 1904 calendar, and cells without addresses", async () => {
    const text = await savedRows('<row><c t="b"><v>1</v></c><c t="b"><v>true</v></c><c t="d"><v>2026-10-24</v></c><c s="1"><v>1</v></c></row>', { formats: [0, 14], settings: '<workbookPr date1904="1"/>' });
    expect(text).toContain("| 1 | TRUE | TRUE | 2026-10-24 | 1904-01-02 |");
  });

  it("lists the cells of a large sheet when a table would hold over a million empty places", async () => {
    const width = 1100;
    const column = (index: number): string => columnName(index + 1);
    // One full first row, then one cell a row: few gaps for each cell, but over a million in all.
    const wide = `<row r="1">${Array.from({ length: width }, (_, i) => numberCell(`${column(i)}1`, i)).join("")}</row>`;
    const cells = 60;
    const rest = Array.from({ length: 1000 }, (_, i) => `<row r="${i + 2}">${Array.from({ length: cells }, (_, j) => numberCell(`${column(j)}${i + 2}`, j)).join("")}</row>`).join("");
    const { filename } = await ingestBytes(workbookBytes({ sheets: [{ name: "Data", rows: wide + rest }] }));
    const text = await readFile(path.join(root, "sources", filename), "utf8");
    expect(text).toContain("- A1: 0\n- B1: 1\n");
    expect(text).not.toContain("| Row |");
  });

  it("lists scattered cells instead of writing a table that is nearly all gaps", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => `<row r="${i + 1}">${numberCell(`${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}${i + 1}`, i)}</row>`).join("");
    const text = await savedRows(rows);
    expect(text).toContain("- AA1: 0\n- BA2: 1\n");
    expect(text).not.toContain("| Row |");
  });
});

describe("what a spreadsheet source leaves out", () => {
  it("leaves out hidden sheets, rows and columns, and names them", async () => {
    const rows = [1, 2, 3, 4].map((row) => `<row r="${row}"${row === 2 || row === 3 ? ' hidden="1"' : ""}>${textCell(`A${row}`, `shown${row}`)}${textCell(`B${row}`, `secret${row}`)}</row>`).join("");
    const text = await saved({ sheets: [{ name: "Data", rows, before: '<cols><col min="2" max="2" hidden="1"/></cols>' }, { name: "Pay", state: "veryHidden", rows: `<row r="1">${textCell("A1", "secret")}</row>` }] });
    expect(text).not.toContain("secret");
    expect(text).toContain("| 1 | shown1 |\n| 4 | shown4 |");
    expect(text).not.toContain("shown2");
    expect(text).toContain('Not included: hidden sheet "Pay"; hidden rows 2-3 and column B of "Data".');
    expect(text).toContain("Left out because they are hidden: rows 2-3 and column B.");
  });

  it("leaves out every column of hidden ranges that overlap", async () => {
    const before = [[3, 3], [1, 1], [1, 2]].map(([min, max]) => `<col min="${min}" max="${max}" hidden="1"/>`).join("");
    const text = await saved({ sheets: [{ name: "Data", before: `<cols>${before}</cols>`, rows: `<row r="1">${["A1", "B1", "C1"].map((at) => textCell(at, "secret")).join("")}${textCell("D1", "shown")}</row>` }] });
    expect(text).not.toContain("secret");
    expect(text).toContain("columns A-C");
    expect(text).toContain("| 1 | shown |");
  });

  it("keeps the rows a workbook writes out when it hides all unused rows", async () => {
    // As Excel saves it: `zeroHeight` hides the rows that are not written out; a hidden one that is says so itself.
    const rows = `<row r="1">${textCell("A1", "shown")}</row><row r="2" hidden="1">${textCell("A2", "secret")}</row>`;
    const text = await savedRows(rows, { sheets: [{ name: "Data", before: '<sheetFormatPr defaultRowHeight="15" zeroHeight="1"/>', rows }] });
    expect(text).toContain("| 1 | shown |");
    expect(text).not.toContain("secret");
  });

  it.each([" true ", "TRUE", "yes"])("treats a row marked hidden=%p as hidden", async (hidden) => {
    const text = await savedRows(`<row r="1">${textCell("A1", "shown")}</row><row r="2" hidden="${hidden}">${textCell("A2", "secret")}</row>`);
    expect(text).not.toContain("secret");
    expect(text).toContain("Left out because they are hidden: row 2.");
  });

  it("leaves out rows and columns stored with no height or width", async () => {
    const rows = `<row r="1">${textCell("A1", "shown")}${textCell("B1", "secret")}</row><row r="2" ht="0" customHeight="1">${textCell("A2", "secret")}</row>`;
    const text = await saved({ sheets: [{ name: "Data", before: '<cols><col min="2" max="2" width="0" customWidth="1"/></cols>', rows }] });
    expect(text).not.toContain("secret");
    expect(text).toContain("Left out because they are hidden: row 2 and column B.");
  });

  it("names charts, images and comments, and records merged cells", async () => {
    const extraParts = ["xl/charts/chart1.xml", "xl/charts/chart2.xml", "xl/media/image1.png", "xl/comments1.xml"].map((name) => ({ name, data: "x" }));
    const text = await saved({ extraParts, sheets: [{ name: "Data", rows: `<row r="1">${textCell("A1", "Title")}</row>`, after: '<mergeCells><mergeCell ref="A1:C1"/></mergeCells>' }, { name: "Graph", isChart: true }] });
    expect(text).toContain('Not included: sheet without cells "Graph"; 2 charts; 1 image; 1 sheet with cell comments.');
    expect(text).toContain("Merged cells, with the content in the first cell of each: A1:C1.");
  });
});

describe("a spreadsheet that cannot be read", () => {
  /** A workbook with one sheet holding exactly `rows`. */
  const withRows = (rows: string, rest: Partial<WorkbookSpec> = {}): Buffer => workbookBytes({ sheets: [{ name: "Data", rows }], ...rest });
  const longText = `<t>${"x".repeat(32_767)}</t>`;
  const repeats = Array.from({ length: 3000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`).join("");
  const good = workbookBytes({ sheets: [{ name: "Data", rows: `<row r="1">${textCell("A1", "x")}</row>` }] });
  const secret = { name: "Pay", state: "hidden", rows: `<row r="1">${textCell("A1", "secret")}</row>` };
  const doctype = workbookBytes({ sheets: [{ name: "Data" }], extraParts: [] , settings: "<!DOCTYPE a>" });
  it.each([
    ["a cut-off file", good.subarray(0, good.length - 40), "truncated or damaged"],
    ["a password-protected or .xls file", Buffer.from("d0cf11e0a1b11ae100", "hex"), "password-protected or in the older .xls format"],
    ["a file that is not a workbook", Buffer.from("just text"), "truncated or damaged"],
    ["malformed XML", doctype, "is not well-formed XML|declares a DOCTYPE"],
    ["a cell stored under another row", withRows('<row r="1" hidden="1"><c r="A2"><v>99</v></c></row>'), "cell A2 is stored in row 1"],
    ["a cell address off the sheet", withRows('<row r="2"><c r="XFE2"><v>1</v></c></row>'), "XFE2 is not a cell address"],
    ["the same cell twice", withRows('<row r="1"><c r="A1"><v>1</v></c><c r="A1"><v>2</v></c></row>'), "cell A1 is stored twice"],
    ["a hidden column range without bounds", workbookBytes({ sheets: [{ name: "Data", before: '<cols><col max="2" hidden="1"/></cols>' }] }), "a hidden column range is not on the sheet"],
    ["a sheet whose part is missing from the list", workbookBytes({ sheets: [{ name: "Data", isUnlinked: true }] }), 'sheet "Data" is not linked to its cells'],
    ["a visible sheet that leads to a hidden sheet's cells", workbookBytes({ sheets: [secret, { name: "Data", target: "worksheets/SHEET1.XML" }] }), 'sheet "Data" has the same cells part as another sheet'],
    ["a hidden chart sheet that leads to a visible sheet's cells", workbookBytes({ sheets: [{ ...secret, state: "visible" }, { name: "Graph", state: "hidden", isChart: true, target: "worksheets/sheet1.xml" }] }), 'sheet "Graph" has the same cells part as another sheet'],
    ["two links with one id", workbookBytes({ sheets: [secret, { name: "Data", link: "s1" }] }), 'two links share the id "s1"'],
    ["a sheet entry that opens another entry's data", workbookBytes({ sheets: [secret, { name: "Data", rows: secret.rows, aliasOf: "xl/worksheets/sheet1.xml" }] }), "does not match its own header"],
    ["a sheet whose columns have no width unless they say so", workbookBytes({ sheets: [{ name: "Data", before: '<sheetFormatPr defaultRowHeight="15" defaultColWidth="0"/>', rows: secret.rows }] }), "its rows or columns have no size by default"],
    ["text repeated until it is enormous", withRows(repeats, { sharedStrings: [longText] }), "over the limit of"],
    ["a workbook whose only content is hidden", workbookBytes({ sheets: [{ name: "Pay", state: "hidden", rows: `<row r="1">${textCell("A1", "x")}</row>` }] }), 'no visible cells with content \\(not included: hidden sheet "Pay"\\)'],
  ])("is refused with a reason and saves nothing: %s", async (_label, bytes, reason) => {
    await expect(ingestBytes(bytes)).rejects.toThrow(new RegExp(`Cannot read spreadsheet .*(?:${reason})`));
    expect(await readdir(root)).toEqual(["q3_budget.xlsx"]);
  });

  it("is refused when it is over the size limit, before it is read", async () => {
    const file = path.join(root, "huge.xlsx");
    await writeFile(file, "");
    await truncate(file, 100 * 1024 * 1024 + 1);
    await expect(ingestSource(root, file)).rejects.toThrow("at most 100 MiB");
  });
});
