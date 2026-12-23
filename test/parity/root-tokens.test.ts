/**
 * @file test/parity/root-tokens.test.ts
 * @description Windows witnesses for the parity root tokenizer: a native `<root>\wiki\concepts\orphan.md` (plain, or
 * JSON-escaped inside JSON text) becomes `<ROOT>/wiki/concepts/orphan.md`, while a JSON escape after the path, any
 * backslash outside a rooted path, a path under another root and the POSIX form are left exactly as printed.
 */
import { expect, it } from "bun:test";
import { tokenizeRoot } from "./root-tokens.js";

const ROOT = String.raw`C:\Users\runner\AppData\Local\Temp\llmwiki-parity-ab12`;
const VARIANTS = [ROOT, "llmwiki-parity-ab12"];

it("respells a plain native path tail with slashes", () => {
  expect(tokenizeRoot(`${ROOT}\\wiki\\concepts\\orphan.md`, VARIANTS, true)).toBe("<ROOT>/wiki/concepts/orphan.md");
  expect(tokenizeRoot(`missing ${ROOT}\\wiki\\a.md and ${ROOT}\\raw\\b.txt.`, VARIANTS, true)).toBe("missing <ROOT>/wiki/a.md and <ROOT>/raw/b.txt.");
});

it("respells a JSON-escaped path tail, and leaves a following JSON escape such as \\n alone", () => {
  const escaped = ROOT.split("\\").join("\\\\");
  const text = String.raw`{"file":"${escaped}\\wiki\\concepts\\orphan.md","note":"line\nnext","other":"C:\\Elsewhere\\x"}`;
  expect(tokenizeRoot(text, VARIANTS, true)).toBe(String.raw`{"file":"<ROOT>/wiki/concepts/orphan.md","note":"line\nnext","other":"C:\\Elsewhere\\x"}`);
  expect(tokenizeRoot(String.raw`path ${escaped}\\wiki\\a.md\nrest`, VARIANTS, true)).toBe(String.raw`path <ROOT>/wiki/a.md\nrest`);
});

it("never flattens a backslash that is not part of a path under the root", () => {
  const text = String.raw`regex \d+\.md, Windows C:\Other\place\file.md, escape \n`;
  expect(tokenizeRoot(text, VARIANTS, true)).toBe(text);
});

it("tokenizes a bare basename and leaves POSIX paths and backslashes untouched", () => {
  expect(tokenizeRoot("title llmwiki-parity-ab12", VARIANTS, true)).toBe("title <ROOT>");
  const posix = ["/tmp/llmwiki-parity-ab12", "llmwiki-parity-ab12"];
  expect(tokenizeRoot("/tmp/llmwiki-parity-ab12/wiki/a.md and a\\b", posix, false)).toBe("<ROOT>/wiki/a.md and a\\b");
});
