/**
 * @file test/zip-directory.test.ts
 * @description The ZIP reader refuses archives it cannot read safely, and
 * never returns bytes that differ from what was stored.
 */

import { describe, expect, it } from "bun:test";
import { MAX_DECLARED_PACKAGE_BYTES, readZipDirectory, readZipEntry } from "../src/ingest/zip-directory.js";
import { zip } from "./fixtures/zip-writer.js";

const CAP = 1024;
const part = { name: "a.xml", data: "<a>hello</a>" };
const ZIP64_EXTRA = new Uint8Array([1, 0, 0, 0]);

describe("reading a ZIP package", () => {
  it.each([false, true])("returns an entry's bytes (compressed: %p)", (deflate) => {
    const bytes = zip([{ ...part, deflate }]);
    const [entry] = readZipDirectory(bytes);
    expect(readZipEntry(bytes, entry!, CAP).toString()).toBe(part.data);
  });

  it.each([
    ["a cut-off archive", zip([part]).subarray(0, 40), "truncated or damaged"],
    ["an encrypted entry", zip([{ ...part, encrypted: true }]), "encrypted"],
    ["two entries with one name", zip([part, { ...part, name: "A.XML" }]), "duplicate"],
    ["a ZIP64 entry", zip([{ ...part, centralExtra: ZIP64_EXTRA }]), "ZIP64"],
    ["an oversized total", zip([part], { declaredSizes: { "a.xml": MAX_DECLARED_PACKAGE_BYTES + 1 } }), "over the"],
  ])("refuses %s", (_label, bytes, reason) => {
    expect(() => readZipDirectory(bytes)).toThrow(reason);
  });

  it("refuses an entry that leads to another entry's data", () => {
    const bytes = zip([part, { ...part, name: "b.xml", aliasOf: "a.xml" }]);
    expect(() => readZipDirectory(bytes)).toThrow('"b.xml" does not match its own header');
  });

  it("refuses an entry whose own header names another compression method", () => {
    const bytes = zip([part]);
    bytes.writeUInt16LE(8, 8);
    expect(() => readZipDirectory(bytes)).toThrow("does not match its own header");
  });

  it("refuses an entry whose header is inside another entry", () => {
    // Both names are right, and both data offsets are the first entry's: its extra field holds the second's header.
    const inner = zip([{ ...part, name: "b.xml" }]).subarray(0, 35);
    const bytes = zip([{ ...part, localExtra: inner }, { ...part, name: "b.xml", localOffset: 35 }]);
    expect(() => readZipDirectory(bytes)).toThrow("overlaps");
  });

  it("stops an entry that expands past its cap", () => {
    const bytes = zip([{ name: "a.xml", data: "x".repeat(CAP + 1), deflate: true }]);
    expect(() => readZipEntry(bytes, readZipDirectory(bytes)[0]!, CAP)).toThrow("expands past");
  });

  it("refuses an entry whose size is not the declared one", () => {
    const bytes = zip([part], { declaredSizes: { "a.xml": 5 } });
    expect(() => readZipEntry(bytes, readZipDirectory(bytes)[0]!, CAP)).toThrow("damaged");
  });

  it("refuses an entry whose bytes were changed", () => {
    const bytes = zip([part]);
    bytes.write("j", bytes.indexOf("hello"));
    expect(() => readZipEntry(bytes, readZipDirectory(bytes)[0]!, CAP)).toThrow("checksum");
  });
});
