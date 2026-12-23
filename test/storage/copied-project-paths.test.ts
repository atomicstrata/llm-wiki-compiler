/**
 * @file test/storage/copied-project-paths.test.ts
 * @description The copied-project doubles hold a project as a SERIALIZED form (slash-separated keys on every host)
 * while production builds native relative paths. Lookups convert only the platform's own separator at the
 * boundary: the identity on POSIX (a backslash there is a literal filename character), backslash to slash on
 * Windows. Display comparisons do the same after `path.relative`.
 */
import { describe, expect, it } from "bun:test";
import path from "node:path";
import { heldText, holdsFile, listingOf, slashed, type Copy } from "./copied-project.js";

const copy: Copy = {
  files: new Map([["wiki/concepts/alpha.md", "alpha text"]]),
  listings: new Map([["wiki/concepts", [{ name: "alpha.md", kind: "file" as const }]]]),
};

describe("slashed", () => {
  it("converts the Windows separator and nothing else", () => {
    expect(slashed("wiki\\concepts\\alpha.md", "\\")).toBe("wiki/concepts/alpha.md");
    expect(slashed("wiki/concepts/alpha.md", "\\")).toBe("wiki/concepts/alpha.md");
    expect(slashed("", "\\")).toBe("");
  });

  it("is the identity where the separator is already a slash, keeping a literal backslash in a name", () => {
    expect(slashed("wiki/concepts/a\\b.md", "/")).toBe("wiki/concepts/a\\b.md");
  });

  it("turns a Windows path.relative into the display form the suites compare", () => {
    const relative = path.win32.relative("C:\\work\\project", "C:\\work\\project\\wiki\\concepts\\alpha.md");
    expect(relative).toBe("wiki\\concepts\\alpha.md");
    expect(slashed(relative, "\\")).toBe("wiki/concepts/alpha.md");
  });
});

describe("recorded Windows calls", () => {
  const root = "D:\\Users\\x\\project";
  const cut = (call: string): string => slashed(call.split(`${root}\\`).join(""), "\\");

  it("cut to the same exact form as POSIX when a string argument is recorded as written", () => {
    const call = `rename ${root}\\.llmwiki\\last-lint.json.id.tmp "${root}\\.llmwiki\\last-lint.json"`;
    expect(cut(call)).toBe('rename .llmwiki/last-lint.json.id.tmp ".llmwiki/last-lint.json"');
  });

  it("would NOT cut when the argument is JSON-escaped, which doubles every backslash (why the tape does not)", () => {
    const escaped = `rename ${root}\\.llmwiki\\a.tmp ${JSON.stringify(`${root}\\.llmwiki\\last-lint.json`)}`;
    expect(cut(escaped)).toContain("//");
  });
});

describe("lookups over the copy take the host's own native relative paths", () => {
  const native = path.join("wiki", "concepts", "alpha.md");

  it("finds a held file and listing through path.join, and still rejects what is not held", () => {
    expect(heldText(copy, native)).toBe("alpha text");
    expect(holdsFile(copy, native)).toBe(true);
    expect(listingOf(copy, path.join("wiki", "concepts"))?.map((entry) => entry.name)).toEqual(["alpha.md"]);
    expect(() => heldText(copy, path.join("wiki", "concepts", "missing.md"))).toThrow(/not held/);
    expect(listingOf(copy, path.join("wiki", "absent"))).toBeUndefined();
    expect(holdsFile(copy, path.join("wiki", "absent.md"))).toBe(false);
  });

  it("rejects an input that is not the held key (no normalization of unrelated spellings)", () => {
    expect(holdsFile(copy, "wiki//concepts/alpha.md")).toBe(false);
    expect(holdsFile(copy, "./wiki/concepts/alpha.md")).toBe(false);
  });
});
