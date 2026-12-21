/**
 * @file test/storage/logged-paths.test.ts
 * @description Windows witnesses for the call-line reader the real-disk storage tests share: with a backslash
 * separator and a drive-prefixed root, the root is removed and only the leading path token is respelled with
 * slashes, leaving the arguments after it exactly as the mock logged them.
 */
import { expect, it } from "bun:test";
import { relativeCall } from "./logged-paths.js";

const WINDOWS_ROOT = "C:\\Users\\runner\\AppData\\Local\\Temp\\eval-reads-ab12";

it("removes a Windows root and respells the path token with slashes", () => {
  expect(relativeCall(`appendFile ${WINDOWS_ROOT}\\.llmwiki\\eval\\history.jsonl`, WINDOWS_ROOT, "\\"))
    .toBe("appendFile .llmwiki/eval/history.jsonl");
});

it("leaves arguments after the path exactly as logged, including an escaped Windows path", () => {
  const target = JSON.stringify(`${WINDOWS_ROOT}\\.llmwiki\\eval\\report.json`);
  expect(relativeCall(`rename ${WINDOWS_ROOT}\\a\\b.tmp | ${target}`, WINDOWS_ROOT, "\\"))
    .toBe(`rename a/b.tmp | ${target.split(`${WINDOWS_ROOT}\\`).join("")}`);
});

it("is the identity on POSIX lines apart from removing the root", () => {
  expect(relativeCall("readFile /tmp/x/sources/a.md [\"utf-8\"]", "/tmp/x", "/")).toBe("readFile sources/a.md [\"utf-8\"]");
});
