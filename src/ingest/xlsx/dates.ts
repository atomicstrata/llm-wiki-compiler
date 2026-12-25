/**
 * @file src/ingest/xlsx/dates.ts
 * @description Turns a spreadsheet's day count into a date a reader cannot misread.
 *
 * `03/04/26` means two different days in two countries, so every date is
 * written as YYYY-MM-DD whatever the cell's own layout. Day counts start in
 * 1900, or in 1904 for workbooks that say so. The 1900 calendar wrongly has a
 * 29 February 1900 (day 60); that count names no real day and is left as is.
 */

const SECONDS_PER_DAY = 86_400;
const MS_PER_SECOND = 1000;
const FAKE_LEAP_DAY = 60;
/** 9999-12-31, the last date a spreadsheet can hold. */
const LAST_DAY = 2_958_465;

const two = (value: number): string => String(value).padStart(2, "0");

/** `HH:MM:SS` for a number of seconds; hours may pass 24. */
function clock(seconds: number): string {
  return `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}

/** An elapsed time such as `26:30:00`. */
export function elapsedText(days: number): string {
  return clock(Math.round(days * SECONDS_PER_DAY));
}

/** Slack for a day count typed or stored with few digits: a millisecond, and less for a short time. */
const EXACT_WITHIN_SECONDS = 0.001;
const EXACT_WITHIN_SHARE = 1e-6;

/** Seconds since midnight as written. Rounding never carries a moment into the next day. */
const writtenSeconds = (dayPart: number): number => Math.min(SECONDS_PER_DAY - 1, Math.round(dayPart * SECONDS_PER_DAY));

/** Whether a day count is a whole number of seconds, so writing seconds loses nothing. */
export function isWholeSeconds(days: number): boolean {
  const dayPart = days - Math.floor(days);
  const slack = Math.min(EXACT_WITHIN_SECONDS, days * SECONDS_PER_DAY * EXACT_WITHIN_SHARE);
  return Math.abs(dayPart * SECONDS_PER_DAY - writtenSeconds(dayPart)) <= slack;
}

/** What a cell's layout shows of a date. */
export interface DateParts { date: boolean; time: boolean }

/**
 * A day count as text, or undefined when it names no day.
 *
 * A part the layout hides is still written when the value holds it, so nothing
 * is dropped: a time under a date-only layout, or a day under a time-only one.
 */
export function dateText(serial: number, uses1904: boolean, parts: DateParts): string | undefined {
  const day = Math.floor(serial);
  const seconds = writtenSeconds(serial - day);
  if (serial < 0 || day > LAST_DAY || (!uses1904 && day === FAKE_LEAP_DAY)) return undefined;
  // Day 0 is a time alone, except in the 1904 calendar, where it is also a real day.
  if (day === 0 && (!uses1904 || !parts.date)) return seconds > 0 || !parts.date ? clock(seconds) : undefined;
  const epoch = uses1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, day > FAKE_LEAP_DAY ? 30 : 31);
  const date = new Date(epoch + day * SECONDS_PER_DAY * MS_PER_SECOND).toISOString().slice(0, 10);
  return parts.time || seconds > 0 ? `${date} ${clock(seconds)}` : date;
}
