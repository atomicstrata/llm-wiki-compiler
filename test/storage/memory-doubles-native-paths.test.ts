/**
 * @file test/storage/memory-doubles-native-paths.test.ts
 * @description The in-memory storage doubles are keyed with slashes (a serialized project), while the code under test
 * hands them natively joined paths (`path.join`, backslashes on Windows). This pins that the compile memory stores and the
 * copy-backed local reads answer a native path; on POSIX the two spellings coincide, so it is the native Windows run
 * (or a run with `path` pinned to win32) that makes it bite.
 */
import path from "node:path";
import { expect, it } from "bun:test";
import { memoryStores, put, type Held } from "./compile-memory-steps.js";
import { copiedLocalReadsOf } from "./copied-local-reads.js";
import type { Copy } from "./copied-project.js";

it("the memory doubles answer natively joined paths", async () => {
  const held: Held = { files: new Map(), dirs: new Set() } as unknown as Held;
  put(held, "wiki/concepts/a.md", "A");
  const { reads, records } = memoryStores(held);
  const native = path.join("wiki", "concepts", "a.md");
  expect([await reads.readText(native), await reads.exists(path.join("wiki", "concepts")), await records.exists(native)]).toEqual(["A", true, true]);
  expect(await reads.listNames(path.join("wiki", "concepts"))).toEqual(["a.md"]);
  const copy: Copy = { files: new Map([["wiki/concepts/a.md", "A"]]), listings: new Map([["wiki/concepts", [{ name: "a.md", kind: "file" }]], ["wiki", [{ name: "concepts", kind: "directory" }]]]) };
  const local = copiedLocalReadsOf(copy, () => {});
  expect([await local.readText(native), await local.exists(path.join("wiki", "concepts")), await local.statNoFollow(native)]).toEqual(["A", true, "file"]);
});
