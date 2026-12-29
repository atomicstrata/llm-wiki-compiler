/**
 * @file test/viewer-original-revision.test.ts
 * @description The source page and its link to the original file belong to one
 * version of the source. When the source is ingested again while its page is
 * open, or while it loads, the old link must not open the new file at the old
 * page. The page code runs against the real server and the real ingest.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ingestSource } from "../src/commands/ingest.js";
// @ts-expect-error -- viewer scripts are plain JavaScript without type declarations.
import { renderSourceDetail } from "../src/viewer/assets/viewer-access-detail.js";
import { startViewerServer } from "../src/viewer/server.js";
import { buildViewerSnapshot } from "../src/viewer/snapshot.js";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";
import { pagedPdf } from "./fixtures/paged-pdf.js";
import { useViewerDocument } from "./fixtures/viewer-document.js";
import { stubGlobal } from "./stubs.js";

const roots = managedTempRoots();
const context = useViewerDocument();
const realFetch = globalThis.fetch;
const V1 = pagedPdf(["North pier needs new piles", "South pier passed inspection"]);
const V2 = pagedPdf(["Cover", "Contents", "North pier needs new piles", "South pier passed inspection"]);
let root: string, file: string, base: string;
let server: Awaited<ReturnType<typeof startViewerServer>>;

/** Ingest the same local file again with new contents. */
async function ingest(bytes: Uint8Array): Promise<void> {
  await writeFile(file, bytes);
  await ingestSource(root, file, [], { keepOriginal: true });
}

beforeEach(async () => {
  root = await roots.create("viewer-revision");
  file = path.join(await roots.create("viewer-revision-in"), "report.pdf");
  await ingest(V1);
  server = await startViewerServer(await buildViewerSnapshot(root), { host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});
afterEach(async () => { await server.close(); await roots.cleanup(); });

/** Send the page's requests to the server; `beforeContent` runs between its two requests. */
function connectPage(beforeContent = async (): Promise<void> => {}): void {
  stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/content")) await beforeContent();
    return realFetch(`${base}${url}`, init);
  });
}

/** Open the cited line on the source page and return the link to the original, if any. */
async function openPage(line: number): Promise<string | null> {
  await renderSourceDetail(context.main, { filename: "report.md", start: line, end: line });
  return context.main.querySelector(".source-original a")?.getAttribute("href") ?? null;
}

const bytesAt = async (href: string): Promise<{ status: number; bytes: Buffer }> => {
  const response = await realFetch(`${base}${href}`);
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
};

describe("the link to the original belongs to the version on the page", () => {
  it("refuses an old link after the source is ingested again, and a new page's link works", async () => {
    connectPage();
    const old = (await openPage(9))!;
    expect(old).toEndWith("#page=1");
    expect((await bytesAt(old)).bytes.equals(V1)).toBe(true);
    await ingest(V2);
    const stale = await bytesAt(old);
    expect([stale.status, stale.bytes.includes("%PDF"), stale.bytes.toString().includes("Reload")]).toEqual([409, false, true]);
    const fresh = await bytesAt((await openPage(9))!);
    expect([fresh.status, fresh.bytes.equals(V2)]).toEqual([200, true]);
  });

  it("does not mix two versions when the source changes while the page loads", async () => {
    connectPage(() => ingest(V2));
    expect(await openPage(9)).toBeNull();
    expect(context.main.querySelector(".source-preview")).toBeNull();
    expect(context.main.textContent).toContain("changed while this page was loading");
  });

  it("refuses a link that names no version", async () => {
    expect((await bytesAt("/api/source/report.md/original")).status).toBe(409);
  });
});
