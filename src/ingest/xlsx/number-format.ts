/**
 * @file src/ingest/xlsx/number-format.ts
 * @description Shows a stored number the way its cell's format does.
 *
 * A bare 0.253 or 45931 loses the unit a reader needs, so percent signs,
 * currency symbols, thousands separators and dates come from the format code.
 * Only the common grammar is applied. A code outside it (fractions, scientific
 * layouts, conditions, digits split by text) is never approximated: the plain
 * number is shown with the code beside it. When a format rounds, scales, hides
 * the sign or shows no digits at all, the stored number follows in brackets, so
 * nothing is lost.
 */

import { dateText, elapsedText, isWholeSeconds, type DateParts } from "./dates.js";
import { plainNumber, roundDecimal, storedNumber } from "./decimal.js";

const DATE = "yyyy-mm-dd";
const TIME = "h:mm:ss";
/** The symbol of these built-in formats depends on the author's computer, so the file does not say which currency it was. */
const CURRENCY = '" [currency]"';
/** Formats a workbook may use by number alone. */
const BUILT_IN: Readonly<Record<number, string>> = {
  1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  5: `#,##0${CURRENCY}`, 6: `#,##0${CURRENCY}`, 7: `#,##0.00${CURRENCY}`, 8: `#,##0.00${CURRENCY}`,
  14: DATE, 15: DATE, 16: DATE, 17: DATE, 18: TIME, 19: TIME, 20: TIME, 21: TIME, 22: `${DATE} ${TIME}`,
  37: "#,##0;(#,##0)", 38: "#,##0;(#,##0)", 39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;(#,##0.00)",
  41: "#,##0;(#,##0)", 42: `#,##0${CURRENCY}`, 43: "#,##0.00;(#,##0.00)", 44: `#,##0.00${CURRENCY}`,
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss", 48: "##0.0E+0", 49: "@",
};
/** Built-in ids whose layout varies by language but which are all dates. */
const isRegionalDate = (id: number): boolean => (id >= 27 && id <= 36) || (id >= 50 && id <= 58);

/** The format code for a style's number-format id: the workbook's own, a built-in one, or none. */
export function formatCode(id: number, custom: ReadonlyMap<number, string>): string {
  return custom.get(id) ?? BUILT_IN[id] ?? (isRegionalDate(id) ? DATE : "General");
}

/** One part of a format code. `unsupported` marks anything this file does not apply. */
type Token = { kind: "literal" | "digits" | "date" | "elapsed" | "percent" | "general" | "text" | "unsupported"; text: string };

const TOKEN = /"([^"]*)"|\\(.)|_.|\*.|\[\$([^\]-]*)[^\]]*\]|\[(h+|m+|s+)\]|\[(?:black|blue|cyan|green|magenta|red|white|yellow|color ?\d+)\]|(general)|(e[+-])|([#0?][#0?.,]*|\.[#0?]+)|(%)|(am\/pm|a\/p|[ymdhs]+)|(@)|([-$+():!^&'~{}<>= ,.]|[^\p{ASCII}])|./giu;

/** What each capture group of {@link TOKEN} is, in order. */
const GROUP_KINDS: readonly Token["kind"][] = ["literal", "literal", "literal", "elapsed", "general", "unsupported", "digits", "percent", "date", "text", "literal"];

/** Split one section of a code into tokens. Padding (`_x`, `*x`) and colors change no content and are dropped. */
function tokens(section: string): Token[] {
  const found: Token[] = [];
  for (const match of section.matchAll(TOKEN)) {
    const group = GROUP_KINDS.findIndex((_, index) => match[index + 1] !== undefined);
    if (group >= 0) found.push({ kind: GROUP_KINDS[group]!, text: match[group + 1]! });
    else if (match[0].length === 1) found.push({ kind: "unsupported", text: match[0] });
  }
  return found;
}

/** Excel's own limit on a code; a longer one is not a format. */
const MAX_CODE_LENGTH = 255;
/** A section that applies only above or below some number, such as `[>100]`. */
const CONDITION = /^\s*(?:\[[^\]]*\]\s*)*\[[<>=]/;

/** Split a code at the semicolons that separate its sections, not those inside text. */
function sections(code: string): string[] {
  const parts = [""];
  for (const piece of code.match(/"[^"]*"|\\.|\[[^\]]*\]|[^]/gu) ?? []) {
    if (piece === ";") parts.push("");
    else parts[parts.length - 1] += piece;
  }
  return parts;
}

/** Group digits in threes: `13990` → `13,990`. */
const grouped = (digits: string): string => digits.replace(/\B(?=(?:\d{3})+$)/g, ",");

/** A formatted number, or undefined when the code is not applied. */
interface Shown { text: string; exact: boolean }

/** Apply a digit pattern such as `#,##0.00` to a non-negative number. */
function showDigits(value: number, pattern: string, percents: number): Shown & { zero: boolean } {
  const scaling = /,*$/.exec(pattern)![0].length;
  const [whole = "", places = ""] = pattern.slice(0, pattern.length - scaling).split(".");
  const rounded = roundDecimal(value, percents * 2 - scaling * 3, places.length);
  const required = places.replace(/[#?]+$/, "").length;
  const kept = rounded.fraction.slice(required).replace(/0+$/, "");
  const fraction = rounded.fraction.slice(0, required) + kept;
  const integer = rounded.integer.padStart((whole.match(/0/g) ?? []).length, "0");
  const text = (whole.includes(",") ? grouped(integer) : integer) + (fraction ? `.${fraction}` : "");
  // `12` for 12,000 reads as twelve unless the thousands are named, which text in any language may or may not do.
  return { text, exact: rounded.exact && (scaling === 0 || value === 0), zero: !/[1-9]/.test(rounded.integer + rounded.fraction) };
}

const NUMBER_KINDS: ReadonlySet<Token["kind"]> = new Set(["literal", "digits", "percent", "general"]);
/** A section that shows only fixed text, such as `"n/a"`. */
const NO_DIGITS: Token = { kind: "digits", text: "" };

/** The one digit pattern of a number section, or undefined when the section is not a plain number layout. */
function digitPattern(parts: Token[]): Token | undefined {
  const patterns = parts.filter((part) => part.kind === "digits" || part.kind === "general");
  const [pattern = NO_DIGITS] = patterns;
  const isPlain = parts.every((part) => NUMBER_KINDS.has(part.kind)) && patterns.length <= 1 && pattern.text.split(".").length <= 2;
  return isPlain ? pattern : undefined;
}

/** The digits a pattern shows, without the text around them. */
function shownDigits(value: number, pattern: Token, percents: number): ReturnType<typeof showDigits> {
  if (pattern === NO_DIGITS) return { text: "", exact: false, zero: true };
  if (pattern.kind === "general") return { text: plainNumber(value), exact: true, zero: value === 0 };
  return showDigits(value, pattern.text, percents);
}

/**
 * Whether the text around the digits leaves the number as it is stored: with its
 * own sign and no further digits. A format may drop the minus (`0;0`), show one
 * that is not stored (`-0`), or put a digit beside the number (`"1"0`).
 */
function isFaithful(before: string, after: string, isNegative: boolean): boolean {
  if (/\d[.,]?$/.test(before) || /^[.,]?\d/.test(after)) return false;
  if (!isNegative) return !/[-\u2212(]/.test(before) && !/^\s*[-\u2212]/.test(after);
  const mark = /^[^\p{L}\d]*?([-\u2212(])/u.exec(before)?.[1];
  return mark === "(" ? after.includes(")") : mark !== undefined;
}

/**
 * Show a number through one section that has at most one digit pattern.
 * @param value - The number without its sign.
 * @param sign - The minus to add, when the section does not bring its own.
 */
function showNumber(value: number, parts: Token[], { sign, isNegative }: { sign: string; isNegative: boolean }): Shown | undefined {
  const pattern = digitPattern(parts);
  if (!pattern) return undefined;
  const digits = shownDigits(value, pattern, parts.filter((part) => part.kind === "percent").length);
  const at = parts.indexOf(pattern);
  const joined = (some: Token[]): string => some.map((part) => part.text).join("");
  const before = `${digits.zero ? "" : sign}${joined(parts.slice(0, Math.max(0, at))).trimStart()}`;
  const after = joined(parts.slice(at + 1)).trimEnd();
  // A percent sign in quotes does not multiply by 100, so `5%` stands for 5.
  const hasPlainPercent = parts.some((part) => part.kind === "literal" && /[%\u2030]/.test(part.text));
  return { text: `${before}${digits.text}${after}`.trim(), exact: digits.exact && digits.text !== "" && !hasPlainPercent && isFaithful(before, after, isNegative) };
}

/** Which parts of a date a code shows; `m` is minutes beside hours or seconds, months otherwise. */
function dateParts(parts: Token[]): DateParts {
  const letters = parts.filter((part) => part.kind === "date").map((part) => part.text.toLowerCase()).join(" ");
  const time = /[hs]|a\/p|am\/pm/.test(letters);
  return { time, date: /[yd]/.test(letters) || !time };
}

/** Show a value through a date or elapsed-time section. */
function showDate(value: number, parts: Token[], uses1904: boolean): Shown | undefined {
  if (parts.some((part) => part.kind === "elapsed")) return value < 0 ? undefined : { text: elapsedText(value), exact: isWholeSeconds(value) };
  const text = dateText(value, uses1904, dateParts(parts));
  return text === undefined ? undefined : { text, exact: isWholeSeconds(value) };
}

/** The section that applies to `value`, the number it shows and any minus sign it needs. */
function pickSection(value: number, code: string): { section: string; shown: number; sign: string } {
  const all = sections(code);
  if (value < 0 && all.length > 1) return { section: all[1]!, shown: -value, sign: "" };
  if (value === 0 && all.length > 2) return { section: all[2]!, shown: 0, sign: "" };
  return { section: all[0]!, shown: Math.abs(value), sign: value < 0 ? "-" : "" };
}

/**
 * The text for a stored number under its format code; text that is not a number is returned as it is.
 * @param stored - The number as the file writes it.
 * @param uses1904 - Whether the workbook counts days from 1904.
 */
export function formatNumber(stored: string, code: string, uses1904: boolean): string {
  const number = storedNumber(stored);
  if (!number) return stored;
  const { value, plain, exact } = number;
  if (code.length > MAX_CODE_LENGTH) return `${plain} [format too long]`;
  if (/^(?:general|@)?$/i.test(code)) return plain;
  if (sections(code).some((section) => CONDITION.test(section))) return `${plain} [format ${code}]`;
  const { section, shown, sign } = pickSection(value, code);
  const parts = tokens(section);
  const isDate = parts.some((part) => part.kind === "date" || part.kind === "elapsed");
  const result = isDate ? showDate(Number(plainNumber(value)), parts, uses1904) : showNumber(shown, parts, { sign, isNegative: value < 0 });
  if (result === undefined) return `${plain} [format ${code}]`;
  const hasAllDigits = isDate || exact === plainNumber(value);
  return result.exact && hasAllDigits ? result.text : `${result.text} [${exact}]`.trim();
}
