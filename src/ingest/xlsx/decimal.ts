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
  /** All its digits, except those that are only a calculation's rounding error. */
  plain: string;
}

/** A computed value has at most this many digits; more were written by hand or by another program. */
const COMPUTED_DIGITS = 17;
/** A computed value whose 15 digits end in at least two zeros differs from them only by rounding error. */
const MAX_CLEAN_DIGITS = SIGNIFICANT_DIGITS - 2;
/** Longer than any number written out in full; more is text, and checking its digits could take very long. */
const MAX_NUMBER_LENGTH = 400;
const DECIMAL = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;

/** The significant digits of a decimal: `-0.0120e5` → `12`. */
const significant = (text: string): string => text.replace(/e.*$/i, "").replace(/[-+.]/g, "").replace(/^0+/, "").replace(/0+$/, "");

/**
 * Read a stored number, or undefined when the text is not one.
 *
 * 0.1+0.2 is stored as 0.30000000000000004 and shown as 0.3, as spreadsheets
 * do. A whole number is never shortened: its last digits are part of it.
 */
export function storedNumber(text: string): StoredNumber | undefined {
  if (text.length > MAX_NUMBER_LENGTH) return undefined;
  const written = text.trim();
  const value = Number(written);
  if (!DECIMAL.test(written) || !Number.isFinite(value)) return undefined;
  const shown = plainNumber(value);
  const digits = significant(written);
  const isRoundingError = !Number.isInteger(value) && digits.length <= COMPUTED_DIGITS && significant(shown).length <= MAX_CLEAN_DIGITS;
  const isShort = digits.length <= SIGNIFICANT_DIGITS && (value !== 0 || digits === "");
  return { value, plain: isShort || (value !== 0 && isRoundingError) ? shown : written };
}
