/**
 * Which encoding an HTML body is read in when its labels mislead: a charset
 * inside another quoted parameter, a `<meta>` tag that is only text, and
 * UTF-16 labels on bytes in another encoding or order.
 */

import { describe, expect, it } from "bun:test";
import { decodeHtmlText } from "../src/ingest/html-charset.js";
import { decodeHtmlBody } from "../src/ingest/web-response.js";

// "Привет, мир" in windows-1251.
const RUSSIAN = Buffer.from("cff0e8e2e5f22c20ece8f0", "hex");
const REAL_META = '<meta charset="windows-1251">';

/** A page in windows-1251 with `head` in its head. */
function russianPage(head = ""): Buffer {
  return Buffer.concat([Buffer.from(`<html><head>${head}</head><body><p>`), RUSSIAN, Buffer.from("</p></body></html>")]);
}

/** `text` in UTF-16 without a byte-order mark. */
function utf16(text: string, order: "le" | "be"): Buffer {
  const bytes = Buffer.from(text, "utf16le");
  return order === "le" ? bytes : bytes.swap16();
}

describe("the charset parameter", () => {
  it.each([
    ["inside another quoted parameter", 'text/html; note="a; charset=windows-1252"; charset=windows-1251'],
    ["after an escaped quote in one", 'text/html; note="a\\"; charset=windows-1252"; charset=windows-1251'],
  ])("is not read %s", (_where, contentType) => {
    expect(decodeHtmlText(russianPage(), contentType)).toContain("Привет, мир");
    const meta = `<meta http-equiv="Content-Type" content='${contentType}'>`;
    expect(decodeHtmlText(russianPage(meta), "text/html")).toContain("Привет, мир");
  });

  it.each([
    'charset="windows-1251"', "charset='windows-1251'", "charset = windows-1251", "CHARSET=Windows-1251", 'charset="windows-1251',
  ])("is read when written as %s", (parameter) => {
    expect(decodeHtmlText(russianPage(), `text/html; ${parameter}`)).toContain("Привет, мир");
  });
});

describe("a meta tag that is only text", () => {
  const FAKE = '<meta charset="windows-1252">';

  it.each(["script", "style", "title", "textarea", "SCRIPT"])("is skipped in a %s element", (name) => {
    const head = `<${name} data-x="a>b">x = '${FAKE}';</${name.toLowerCase()} >${REAL_META}`;
    expect(decodeHtmlText(russianPage(head), "text/html")).toContain("Привет, мир");
  });

  it("does not end a script at the end tag of a longer name", () => {
    const head = `<script></scripture>${FAKE}</script>${REAL_META}`;
    expect(decodeHtmlText(russianPage(head), "text/html")).toContain("Привет, мир");
  });

  it.each([
    "<script><!-- x</script>", "<script><!--></script>", "<title><!--></title>",
    '<script><!-- document.write("<script src=x></script>"); //--></script>',
  ])("still counts after %s", (element) => {
    const head = `${element}${REAL_META}<!-- -->`;
    expect(decodeHtmlText(russianPage(head), "text/html")).toContain("Привет, мир");
  });

  it("is skipped in a script that does not end", () => {
    expect(decodeHtmlText(russianPage(`<script>${REAL_META}`), "text/html")).toContain("\uFFFD");
  });

  it("still counts after an element whose name only starts like one", () => {
    expect(decodeHtmlText(russianPage(`<styled>${REAL_META}`), "text/html")).toContain("Привет, мир");
  });
});

describe("a UTF-16 label in the header", () => {
  const PAGE = "<html><body><p>Plain words only.</p></body></html>";

  it.each(["utf-16le", "utf-16be"])("%s is not used for a one-byte page", (charset) => {
    for (const type of ["text/html", "Application/XHTML+XML ", "application/xml", "text/xml"]) {
      expect(decodeHtmlText(russianPage(REAL_META), `${type}; charset=${charset}`)).toContain("Привет, мир");
    }
  });

  it.each(["text/plain", "text/markdown"])("is used for %s whose characters spell a tag byte by byte", (type) => {
    for (const [order, text] of [["le", "格浴㹬 Café"], ["be", "㱨瑭氾 Café"]] as const) {
      const bytes = utf16(text, order);
      expect(bytes.subarray(0, 6).toString("latin1")).toBe("<html>");
      expect(decodeHtmlBody(bytes, `${type}; charset=utf-16${order}`, "https://example.com/a")).toBe(text);
    }
  });

  it("is not used for a one-byte page that holds a zero byte", () => {
    const page = Buffer.from("<meta charset=windows-1252><p>caf\xe9\0!</p>", "latin1");
    expect(decodeHtmlText(page, "text/html; charset=utf-16be")).toBe("<meta charset=windows-1252><p>café\0!</p>");
  });

  it.each([
    ["an ASCII page", PAGE],
    ["a page with typographic quotes", PAGE.replace("Plain", "“Plain”")],
    ["a Japanese page", PAGE.replace("Plain", "日本語の記事")],
    ["plain text without a tag", "Café on King Street"],
    ["text without a space, digit or Latin letter", `日本${"世界".repeat(25)}`],
    ["text with more low zero bytes than high ones", "一日一歩1"],
    ["a page whose characters spell a tag byte by byte", "<p>日本語格浴㹬</p>"],
  ])("is used for %s", (_what, text) => {
    for (const order of ["le", "be"] as const) {
      expect(decodeHtmlText(utf16(text, order), `text/html; charset=utf-16${order}`)).toBe(text);
    }
  });

  it("still leaves an ASCII page in the other byte order to the binary check", () => {
    expect(decodeHtmlText(utf16(PAGE, "le"), "text/html; charset=utf-16be")).toContain("\0");
    expect(decodeHtmlText(utf16(PAGE, "be"), "text/html; charset=utf-16le")).toContain("\0");
  });
});

describe("text in a declared encoding", () => {
  it.each([
    ["big5", "b6c8a8d1b0d1a6d2a143", "僅供參考。"],
    ["gbk", "ceb4d6aad1a1cfeea3ba2573", "未知选项：%s"],
  ])("in %s is kept although it looks much like UTF-8", (charset, hex, expected) => {
    const bytes = Buffer.concat([Buffer.from("Plain words. ".repeat(40)), Buffer.from(hex, "hex")]);
    expect(decodeHtmlText(bytes, `text/html; charset=${charset}`)).toEndWith(expected);
  });
});
