/**
 * @file test/parity/root-tokens.ts
 * @description Turns the volatile temp project root inside a captured value into the stable token `<ROOT>` and, on
 * Windows only, spells the filesystem path that FOLLOWS the token with slashes, so a golden recorded on POSIX
 * (`<ROOT>/wiki/concepts/orphan.md`) matches the native `C:\...\wiki\concepts\orphan.md`. It is a normalization of what
 * the surfaces actually printed, never of the surfaces: it touches only the tail of a path that began at the root,
 * never an arbitrary backslash (an escape such as `\n` in JSON text, a regex, a Windows path that is not under the
 * root), and it changes no wire format and re-records no golden.
 *
 * Two spellings of the root appear: plain (a JSON string value, or CLI text that prints the path), where a separator is
 * one backslash; and JSON-escaped (a path printed inside JSON text), where a separator is two. The root is looked up in
 * the escaped spelling first, and the tail is read with exactly the separator that spelling uses, so `\n` after a
 * path in JSON text is an escape and stays one.
 */

/** Characters that end a path tail: whitespace, quotes and the punctuation that follows a printed path. */
const PATH_END = /[\s"'<>|*?,;]/u;
const JSON_MARK = "<ROOT:json>";
const PLAIN_MARK = "<ROOT:plain>";

/** Backslashes doubled, as a path appears inside JSON text. */
const jsonEscaped = (plain: string): string => plain.split("\\").join("\\\\");

/**
 * Read the path tail that starts at `start` and return it with slashes plus where it ended. `separator` is what one
 * path separator looks like in this spelling: two backslashes in JSON text (a single backslash there is an escape such
 * as `\n`, which ends the path), one backslash in plain text.
 */
function readTail(text: string, start: number, separator: string): { tail: string; end: number } {
  let tail = "";
  let at = start;
  while (at < text.length) {
    if (text.startsWith(separator, at) && at + separator.length < text.length && !PATH_END.test(text[at + separator.length]!)) {
      tail += "/";
      at += separator.length;
    } else if (text[at] === "/" || (text[at] !== "\\" && !PATH_END.test(text[at]!))) {
      tail += text[at];
      at += 1;
    } else break;
  }
  return { tail, end: at };
}

/** Respell the tail after each `mark` with slashes and replace the mark with `<ROOT>`. */
function respellTails(text: string, mark: string, separator: string): string {
  let out = "";
  let at = 0;
  for (let found = text.indexOf(mark, at); found !== -1; found = text.indexOf(mark, at)) {
    const { tail, end } = readTail(text, found + mark.length, separator);
    out += `${text.slice(at, found)}<ROOT>${tail}`;
    at = end;
  }
  return out + text.slice(at);
}

/**
 * Replace every spelling of the root in `text` with `<ROOT>`, and on a backslash platform respell the path tail after
 * it with slashes (only the spelling that matched decides which backslash form is a separator).
 *
 * @param text - A captured string.
 * @param variants - The root's spellings (lexical, real, basename), longest first.
 * @param backslashSeparator - Whether the platform separator is a backslash (the running platform unless a test pins it).
 */
export function tokenizeRoot(text: string, variants: readonly string[], backslashSeparator: boolean): string {
  if (!backslashSeparator) return variants.reduce((out, variant) => out.split(variant).join("<ROOT>"), text);
  // The JSON-escaped spelling of a root is longer, so it is looked up before the plain one it contains no match of.
  const spellings = [
    ...variants.filter((v) => v.includes("\\")).map((v) => ({ variant: jsonEscaped(v), mark: JSON_MARK })),
    ...variants.map((v) => ({ variant: v, mark: PLAIN_MARK })),
  ].sort((a, b) => b.variant.length - a.variant.length);
  let out = text;
  for (const { variant, mark } of spellings) out = out.split(variant).join(mark);
  return respellTails(respellTails(out, JSON_MARK, "\\\\"), PLAIN_MARK, "\\");
}
