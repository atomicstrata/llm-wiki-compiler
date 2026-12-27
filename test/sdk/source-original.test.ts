/**
 * @file test/sdk/source-original.test.ts
 * @description `wiki.getSourceOriginal(id)` returns the file a source was converted
 * from together with that source, read as one version. "None was kept" is null;
 * a copy that is missing or changed is an error, never null.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ingestSource } from "../../src/commands/ingest.js";
import { createWiki } from "../../src/sdk/wiki.js";
import { KEPT_RECORD } from "../../src/sources/originals-record.js";
import { managedTempRoots } from "../fixtures/managed-temp-roots.js";
import { pagedPdf } from "../fixtures/paged-pdf.js";

const roots = managedTempRoots();
const V1 = pagedPdf(["North pier needs new piles"]);
const V2 = pagedPdf(["Cover", "North pier needs new piles"]);
let root: string, file: string;

beforeEach(async () => {
  root = await roots.create("sdk-original");
  file = path.join(await roots.create("sdk-original-in"), "report.pdf");
});
afterEach(() => roots.cleanup());

async function ingest(bytes: Uint8Array, keepOriginal = true): Promise<void> {
  await writeFile(file, bytes);
  await ingestSource(root, file, [], { keepOriginal });
}

describe("wiki.getSourceOriginal", () => {
  it("returns the exact file with the source it belongs to, and follows a new version", async () => {
    const wiki = createWiki({ root });
    for (const [bytes, pages] of [[V1, 1], [V2, 2]] as const) {
      await ingest(bytes);
      const found = (await wiki.getSourceOriginal("report.md"))!;
      expect(Buffer.from(found.bytes).equals(bytes)).toBe(true);
      expect(found.name).toMatch(/^[0-9a-f]{64}\.pdf$/);
      expect(found.source).toEqual((await wiki.getSource("report.md"))!);
      expect(found.source.body).toContain(`-- ${pages} of ${pages} --`);
    }
  });

  it("is null when there is no such source or no original was kept", async () => {
    const wiki = createWiki({ root });
    expect(await wiki.getSourceOriginal("report.md")).toBeNull();
    await ingest(V1, false);
    expect(await wiki.getSourceOriginal("report.md")).toBeNull();
  });

  it("rejects when the copy was changed or removed", async () => {
    await ingest(V1);
    const wiki = createWiki({ root });
    const folder = path.join(root, "originals/report.md");
    const [name] = (await readdir(folder)).filter((entry) => entry !== KEPT_RECORD);
    await writeFile(path.join(folder, name!), "changed");
    await expect(wiki.getSourceOriginal("report.md")).rejects.toThrow("missing or has changed");
    await rm(path.join(folder, name!));
    await expect(wiki.getSourceOriginal("report.md")).rejects.toThrow("missing or has changed");
  });

  it("refuses an id that leaves the sources folder", async () => {
    await expect(createWiki({ root }).getSourceOriginal("../secret.md")).rejects.toThrow();
  });
});
