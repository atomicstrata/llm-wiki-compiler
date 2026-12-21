/**
 * @file test/storage/logged-paths.ts
 * @description Readers for the paths the storage tests' mocks and in-memory doubles are handed. One: the call lines that the storage tests' fs mocks record for real-disk runs. A mock
 * logs `<function> <path> <arguments...>` with the PATH the code under test really passed, which is native: on
 * Windows it has the temp root's drive prefix and backslashes. A test asserts the project-relative, slash form, so
 * this strips the root and spells the path token with slashes. Only the leading path token is touched: the
 * arguments after it (JSON options, a rename's target) are left exactly as logged, and nothing is normalized in
 * the code under test.
 *
 * WHAT IT IS NOT. It does not decide what path the code should pass; a path that is wrong still shows as wrong
 * after the root is removed and the separators are spelled the same way.
 */
import path from "node:path";

/** A native path spelled with slashes, for a double's log line (the code under test passes native paths). */
export function portableMemoryPath(native: string, separator: string = path.sep): string {
  return separator === "/" ? native : native.split(separator).join("/");
}

/**
 * `file` relative to the in-memory `directory` (a slash-form path the double handed out), spelled with slashes.
 * The code under test joins `file` natively, so on Windows it arrives with backslashes while `directory` keeps the
 * double's slashes; the native `path.relative` reads both, where `path.posix.relative` would read the backslashed
 * one as a name relative to the working directory.
 */
export function relativeToMemoryDirectory(directory: string, file: string): string {
  return portableMemoryPath(path.relative(directory, file));
}

/**
 * The call line with `root` removed and its path token spelled with slashes.
 *
 * @param entry - One recorded call: `<function> <path>[ <arguments>]`.
 * @param root - The project root the test minted, as the code under test saw it.
 * @param separator - The platform separator the log was recorded with; native unless a test pins it.
 */
export function relativeCall(entry: string, root: string, separator: string = path.sep): string {
  const stripped = entry.split(`${root}${separator}`).join("");
  const [kind, target, ...rest] = stripped.split(" ");
  const slashed = separator === "/" || target === undefined ? target : target.split(separator).join("/");
  return [kind, slashed, ...rest].filter((part) => part !== undefined).join(" ");
}
