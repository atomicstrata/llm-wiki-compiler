/**
 * @file test/xlsx-number-format.test.ts
 * @description How stored numbers are shown under their cell's format code. The
 * expected texts are what Excel displays, except for dates (always
 * YYYY-MM-DD) and the bracketed stored number after a lossy display.
 */

import { describe, expect, it } from "bun:test";
import { formatCode, formatNumber } from "../src/ingest/xlsx/number-format.js";

const show = (value: number, code: string, uses1904 = false): string => formatNumber(value, code, uses1904);

describe("numbers under a format code", () => {
  it.each([
    [0.1 + 0.2, "General", "0.3"],
    [1234567.891, "#,##0.00", "1,234,567.89 [1234567.891]"],
    [1.005, "0.00", "1.01 [1.005]"],
    [0.253, "0.0%", "25.3%"],
    [0.25312, "0.0%", "25.3% [0.25312]"],
    [-1200, "#,##0_);(#,##0)", "(1,200)"],
    [-1200, "#,##0_);[Red]\\(#,##0\\)", "(1,200)"],
    [-5, "0.00", "-5.00"],
    [-0.001, "0.00", "0.00 [-0.001]"],
    [1200, '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)', "$1,200.00"],
    [0, '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)', "$- [0]"],
    [99.5, "[$€-407]#,##0.00", "€99.50"],
    [12500000, '0.0,,"M"', "12.5M"],
    [12540000, '0.0,,"M"', "12.5M [12540000]"],
    [7, "000", "007"],
    [0.5, "#.00", ".50"],
    [2.5, "0.###", "2.5"],
    [3, '0" kg"', "3 kg"],
    [5, '"n/a"', "n/a [5]"],
    [5, ";;;", "[5]"],
  ])("shows %d with %s as %s", (value, code, text) => {
    expect(show(value, code)).toBe(text);
  });

  it.each([[0.5, "# ?/?"], [12345, "0.00E+00"], [150, "[>100]0;0.0"], [-2, "[>1]0;0.00"], [2, `0${"0".repeat(300)}`], [123456789, "000-00-0000"]])("shows the plain number and the code for %d with %s, which it does not apply", (value, code) => {
    expect(show(value, code)).toBe(`${value} [format ${code.length > 255 ? "too long" : code}]`);
  });
});

describe("dates and times", () => {
  it.each([
    [46319, "m/d/yy", "2026-10-24"],
    [46319, "mmm-yy", "2026-10-24"],
    [46319.5625, "dd/mm/yyyy hh:mm", "2026-10-24 13:30:00"],
    [46319.5625, "dd/mm/yyyy", "2026-10-24 13:30:00"],
    [0.5625, "h:mm AM/PM", "13:30:00"],
    [1.104166667, "[h]:mm", "26:30:00"],
    [46319.999999, "yyyy-mm-dd", "2026-10-24 23:59:59"],
    [46319.99999999999, "yyyy-mm-dd", "2026-10-25"],
    [59, "yyyy-mm-dd", "1900-02-28"],
    [61, "yyyy-mm-dd", "1900-03-01"],
  ])("shows %d with %s as %s", (value, code, text) => {
    expect(show(value, code)).toBe(text);
  });

  it("counts from 1904 when the workbook says so", () => {
    expect(show(0, "yyyy-mm-dd", true)).toBe("1904-01-01");
  });

  it.each([60, -1, 0, 3_000_000])("leaves %d alone, which names no real day", (value) => {
    expect(show(value, "yyyy-mm-dd")).toBe(`${value} [format yyyy-mm-dd]`);
  });
});

describe("format ids", () => {
  it("prefers the workbook's own code, then the built-in one, then none", () => {
    expect(formatCode(164, new Map([[164, "0.0"]]))).toBe("0.0");
    expect(show(0.5, formatCode(9, new Map()))).toBe("50%");
    expect(show(1200, formatCode(7, new Map()))).toBe("1,200.00 [currency]");
    expect(show(46319, formatCode(31, new Map()))).toBe("2026-10-24");
    expect(formatCode(200, new Map())).toBe("General");
  });
});
