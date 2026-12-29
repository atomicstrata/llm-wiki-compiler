/**
 * Shared test helper for code whose order must not follow the host's locale.
 *
 * `localeCompare` with no locale follows the runtime's default collation, and
 * a process cannot switch that: on Windows it is the system's. Under zh-CN, Han
 * characters sort before Latin ones. `standInChineseDefaultCollation` answers
 * every `localeCompare` call that names no locale as a zh-CN host would; a call
 * that names a locale, and an `Intl.Collator` built with one, keeps its own.
 * `restoreDefaultCollation` puts the runtime's method back.
 */

/** `localeCompare` as the runtime defines it, read before any stand-in replaces it. */
const runtimeLocaleCompare: (
  this: string,
  that: string,
  locales?: string | string[],
  options?: Intl.CollatorOptions,
) => number = String.prototype.localeCompare;

/** Make every `localeCompare` call that names no locale compare as a zh-CN host does. */
export function standInChineseDefaultCollation(): void {
  String.prototype.localeCompare = function (
    this: string,
    that: string,
    locales?: string | string[],
    options?: Intl.CollatorOptions,
  ): number {
    return locales === undefined
      ? runtimeLocaleCompare.call(this, that, "zh-CN")
      : runtimeLocaleCompare.call(this, that, locales, options);
  };
}

/** Undo {@link standInChineseDefaultCollation}. */
export function restoreDefaultCollation(): void {
  String.prototype.localeCompare = runtimeLocaleCompare;
}
