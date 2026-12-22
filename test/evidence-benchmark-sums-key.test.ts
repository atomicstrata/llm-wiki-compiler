/**
 * @file test/evidence-benchmark-sums-key.test.ts
 * @description A frozen file's key in FREEZE-SHA256SUMS.txt is slash-separated whatever the host separator is: the file's
 * lines are `<sha256>  <frozen-dir>/<name>` and `readSums` keys them with `path.posix`, so the lookup of a Windows
 * `path.relative` result (`nested-frozen\manifest.json`) must be respelled first or every frozen file reads as unlisted.
 */
import path from "node:path";
import { expect, it } from "bun:test";
import { sumsKey } from "../scripts/evidence-benchmark/live-setup.js";

it("respells a Windows relative path with slashes so it matches the recorded line", () => {
  const relative = path.win32.relative("D:\\run\\base", "D:\\run\\base\\nested-frozen\\manifest.json");
  expect(relative).toBe("nested-frozen\\manifest.json");
  expect(sumsKey(relative, "\\")).toBe("nested-frozen/manifest.json");
});

it("leaves a POSIX relative path untouched, including a backslash that is part of a name", () => {
  expect(sumsKey("frozen/manifest.json", "/")).toBe("frozen/manifest.json");
  expect(sumsKey("frozen/odd\\name.json", "/")).toBe("frozen/odd\\name.json");
});
