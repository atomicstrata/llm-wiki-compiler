/**
 * @file src/ingest/xlsx/decimal.ts
 * @description Rounds a number the way a spreadsheet shows it.
 *
 * A spreadsheet keeps 15 significant digits and rounds a half away from zero,
 * so 1.005 with two decimals is 1.01. `toFixed` works on the binary value and
 * says 1.00. Working on the 15 digits as a big integer gives the shown answer
 * and also tells whether anything was rounded away.
 *
 * The file may hold more digits than that. {@link storedNumber} keeps them, so
 * a long identifier is not saved with its end turned to zeros.
 */

const SIGNIFICANT_DIGITS = 15;

/** A non-negative number rounded to a fixed number of decimals. */
export interface RoundedDecimal {
  /** Digits before the point, without leading zeros (empty for a value under 1). */
  integer: string;
  /** Exactly the requested number of digits after the point. */
  fraction: string;
  /** False when digits were rounded away. */
  exact: boolean;
}

/**
 * Round `value * 10^power` to `decimals` places.
 * @param value - A finite number, zero or more.
 */
export function roundDecimal(value: number, power: number, decimals: number): RoundedDecimal {
  const [mantissa, exponent] = value.toExponential(SIGNIFICANT_DIGITS - 1).split("e");
  const digits = BigInt(mantissa!.replace(".", ""));
  const shift = Number(exponent) - (SIGNIFICANT_DIGITS - 1) + power + decimals;
  const divisor = 10n ** BigInt(Math.max(0, -shift));
  const scaled = digits * 10n ** BigInt(Math.max(0, shift));
  const rounded = ((scaled + divisor / 2n) / divisor).toString().padStart(decimals, "0");
  const split = rounded.length - decimals;
  return { integer: rounded.slice(0, split).replace(/^0+/, ""), fraction: rounded.slice(split), exact: scaled % divisor === 0n };
}

/** A number at the 15 digits a spreadsheet keeps, without format: 0.1+0.2 reads 0.3. */
export function plainNumber(value: number): string {
  return String(Number(value.toPrecision(SIGNIFICANT_DIGITS)));
}

/** A number as the file stores it. */
export interface StoredNumber {
  value: number;
  /** Its text without a format: the 15 digits a spreadsheet shows, then the stored digits in brackets when they differ. */
  plain: string;
  /** Every digit the file holds. */
  exact: string;
}

/** Longer than any number written out in full; more is text, and checking its digits could take very long. */
const MAX_NUMBER_LENGTH = 400;
const DECIMAL = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;

/** The significant digits of a decimal: `-0.0120e5` → `12`. */
const significant = (text: string): string => text.replace(/e.*$/i, "").replace(/[-+.]/g, "").replace(/^0+/, "").replace(/0+$/, "");

/**
 * Read a stored number, or undefined when the text is not one.
 *
 * 0.1+0.2 is stored as 0.30000000000000004 and shown as 0.3 in a spreadsheet.
 * The file does not say whether such digits are rounding error or data, so both
 * are given. A whole number, such as a long identifier, is simply written in full.
 */
export function storedNumber(text: string): StoredNumber | undefined {
  if (text.length > MAX_NUMBER_LENGTH) return undefined;
  const written = text.trim();
  const value = Number(written);
  if (!DECIMAL.test(written) || !Number.isFinite(value)) return undefined;
  const shown = plainNumber(value);
  if (significant(written) === significant(shown)) return { value, plain: shown, exact: shown };
  return { value, plain: Number.isInteger(value) ? written : `${shown} [${written}]`, exact: written };
}
