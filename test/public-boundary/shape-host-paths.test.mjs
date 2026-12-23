/**
 * @file test/public-boundary/shape-host-paths.test.mjs
 * @description The shape comparison's compiler host decides which tree a file belongs to by prefix. TypeScript hands
 * a host file names normalized to forward slashes on every platform, but the trees' roots are built with `path.join`
 * and carry backslashes on Windows, so a prefix test on the platform separator never matched there and every module
 * looked outside both trees (brands were not unified, baseline imports were not remapped). The prefix test must
 * compare in slash form. These cases run the real helpers with the Windows separator over names built by
 * `path.win32` and normalized to forward slashes by TypeScript (`ts.server.toNormalizedPath`, the public form of its `normalizePath`), so the Windows shape is exercised on any host.
 */
import assert from "node:assert/strict";
import path from "node:path";
import ts from "typescript";
import { relativeInside, slashed } from "../../scripts/public-boundary/shapes.mjs";

const { test } = process.versions.bun ? await import("bun:test") : await import("node:test");
const WIN = "\\";
const BASELINE = path.win32.join("D:\\", "a", "proj", ".public-release", "baseline", "abc123");

/** What the compiler passes a host for a baseline file: the joined native name, normalized to forward slashes. */
const hostName = (...parts) => ts.server.toNormalizedPath(path.win32.join(BASELINE, ...parts));

test("the old separator prefix test misses the compiler's normalized name, the slash-form test finds it", () => {
  const name = hostName("src", "types.ts");
  assert.equal(name, "D:/a/proj/.public-release/baseline/abc123/src/types.ts");
  assert.equal(name.startsWith(`${BASELINE}${WIN}src${WIN}`), false);
  assert.equal(relativeInside(BASELINE, name, WIN), "src/types.ts");
});

test("a native backslash spelling of the same file is found too, and a file outside the base is not", () => {
  assert.equal(relativeInside(BASELINE, path.win32.join(BASELINE, "src", "a", "b.ts"), WIN), "src/a/b.ts");
  assert.equal(relativeInside(BASELINE, "D:/a/proj/src/types.ts", WIN), null);
  assert.equal(relativeInside(BASELINE, `${hostName()}-sibling/src/x.ts`, WIN), null, "a longer sibling name does not share the prefix");
});

test("on a slash platform names are untouched, including a literal backslash in a file name", () => {
  assert.equal(relativeInside("/work/base", "/work/base/src/odd\\name.ts", "/"), "src/odd\\name.ts");
  assert.equal(slashed("src/odd\\name.ts", "/"), "src/odd\\name.ts");
});
