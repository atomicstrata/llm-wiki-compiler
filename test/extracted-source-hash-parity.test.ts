/**
 * The hash of the text a compile extracted must equal the hash change
 * detection computes from the same file, byte for byte in every encoding quirk.
 * Otherwise recording the extracted-text hash would make unchanged projects
 * look changed after an upgrade.
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { diskCompileAccess } from "../src/compiler/compile-access.js";
import { extractionSourceHash } from "../src/compiler/extraction-snapshot.js";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "extracted-hash-parity-"));
  await mkdir(path.join(root, "sources"), { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const CASES: Array<[string, Buffer]> = [
  ["plain", Buffer.from("# Title\n\nBody.\n")],
  ["BOM", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# Title\n")])],
  ["CRLF", Buffer.from("# Title\r\n\r\nBody.\r\n")],
  ["invalid UTF-8", Buffer.concat([Buffer.from("bad "), Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from(" bytes\n")])],
  ["empty", Buffer.alloc(0)],
];

describe("extractionSourceHash of the text read for extraction", () => {
  it.each(CASES)("matches the source hash for %s", async (_name, bytes) => {
    await writeFile(path.join(root, "sources/a.md"), bytes);
    const access = diskCompileAccess(root);
    expect(extractionSourceHash(await access.readSource("a.md"))).toBe(await access.hashSource("a.md"));
  });
});
