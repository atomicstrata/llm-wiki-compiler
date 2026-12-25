/**
 * @file test/xlsx-cell-address.test.ts
 * @description Cell addresses, and formulas moved from the cell that stores
 * them to a cell that shares them.
 */

import { describe, expect, it } from "bun:test";
import { columnName, parseAddress, shiftFormula } from "../src/ingest/xlsx/cell-address.js";

describe("cell addresses", () => {
  it.each([[1, "A"], [26, "Z"], [27, "AA"], [702, "ZZ"], [703, "AAA"], [16_384, "XFD"]])("names column %d %s, and reads it back", (column, name) => {
    expect(columnName(column)).toBe(name);
    expect(parseAddress(`${name}7`)).toEqual({ row: 7, column });
  });

  it.each(["", "A0", "7", "XFE1", "A1048577", "a1"])("rejects %p", (address) => {
    expect(parseAddress(address)).toBeUndefined();
  });
});

describe("a formula shared one row down and two columns right", () => {
  it.each([
    ["B2+B3", "D3+D4"],
    ["$B$2+B$3+$B3", "$B$2+D$3+$B4"],
    ["SUM(A1:C10)*2", "SUM(C2:E11)*2"],
    ["SUM(A:B)+SUM($1:3)", "SUM(C:D)+SUM($1:4)"],
    ["'Q1 A1'!B2&\"A1 \"\"B2\"\"\"&Q1!B2", "'Q1 A1'!D3&\"A1 \"\"B2\"\"\"&Q1!D3"],
    ["LOG10(A1)+Rate_A1+Table1[A1]", "LOG10(C2)+Rate_A1+Table1[A1]"],
    ["[1]Sheet1!A1", "[1]Sheet1!C2"],
    ["SUM(Q1:Q2!A1)", "SUM(Q1:Q2!C2)"],
    ["a1+$b$2+sum(c:d)", "C2+$B$2+sum(E:F)"],
    ["log10(a1)+tax_a1+'q1 a1'!b2&\"a1\"", "log10(C2)+tax_a1+'q1 a1'!D3&\"a1\""],
    ["a0+a1", "a0+C2"],
    ["ZIP1+zip1+AB2000000", "ZIP1+zip1+AB2000000"],
  ])("%s becomes %s", (formula, moved) => {
    expect(shiftFormula(formula, { row: 1, column: 2 })).toBe(moved);
  });

  it("becomes #REF! where a reference leaves the sheet", () => {
    expect(shiftFormula("A1+B2", { row: -1, column: 0 })).toBe("#REF!+B1");
  });
});
