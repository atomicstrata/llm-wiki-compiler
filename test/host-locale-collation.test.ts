/**
 * Two orders must not follow the host's locale. `localeCompare` with no locale
 * follows the runtime's default collation, and under zh-CN Han characters sort
 * before Latin ones. On such a host a wiki with a CJK-titled page exported that
 * page first, and last everywhere else; and the goldens of
 * `test/parity-default.test.ts` drifted for a field the comparison calls unordered.
 *
 * A process cannot switch its runtime's default locale, so both tests stand in
 * the zh-CN collation for every `localeCompare` call that names no locale.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { collectExportPages } from "../src/export/collect.js";
import { assertGolden } from "./parity/golden.js";
import { restoreDefaultCollation, standInChineseDefaultCollation } from "./fixtures/host-collation.js";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { writePage } from "./fixtures/write-page.js";

const GOLDEN_DIR = path.join(import.meta.dir, "parity", "__golden__");
const CJK_TITLE = "研究";
/** The order an English host gives: the Latin titles first, the CJK one last. */
const ORDER_ON_AN_ENGLISH_HOST = ["Alpha", "Foo Bar", CJK_TITLE];

/** A recorded golden and its `pages` in reverse of their recorded order. */
function listPagesGoldenReversed(): { pages: unknown[] } {
  const recorded = JSON.parse(readFileSync(path.join(GOLDEN_DIR, "sdk.listPages.json"), "utf-8"));
  return { ...recorded, pages: [...recorded.pages].reverse() };
}

describe("the export's page order", () => {
  let root = "";

  beforeEach(async () => {
    root = await makeTempRoot("export-order-collation");
  });

  afterEach(async () => {
    restoreDefaultCollation();
    await rm(root, { recursive: true, force: true });
  });

  it("does not follow a default collation that sorts Han characters first", async () => {
    const concepts = path.join(root, "wiki/concepts");
    await writePage(concepts, "cjk", { title: CJK_TITLE }, "Concept body.");
    await writePage(concepts, "foo-bar", { title: "Foo Bar" }, "Concept body.");
    await writePage(concepts, "alpha", { title: "Alpha" }, "Concept body.");

    standInChineseDefaultCollation();

    const titles = (await collectExportPages(root)).map((page) => page.title);
    expect(titles).toEqual(ORDER_ON_AN_ENGLISH_HOST);
  });
});

describe("the parity goldens' unordered comparison", () => {
  afterEach(restoreDefaultCollation);

  // Under UPDATE_GOLDEN the helper rewrites the file instead of comparing against it.
  it.skipIf(process.env.UPDATE_GOLDEN !== undefined)("compares an unordered field by one collation, not the host's", () => {
    standInChineseDefaultCollation();

    assertGolden("sdk.listPages", listPagesGoldenReversed(), { unordered: ["pages"] });
  });
});
